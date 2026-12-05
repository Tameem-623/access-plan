import { firstLine } from '../exec.ts';
import type { CheckContext, PlanContext, Provider, Repo, Requirement, Signal } from '../types.ts';
import { envOfPath, ev, evidenceOf, isShell, isTf, isTfvars, isWorkflow, matches, req, sig, uniqBy } from '../util.ts';

const ID = 'aws';

const TF_ACTIONS: [RegExp, string][] = [
  [/^aws_s3_/, 's3:*'],
  [/^aws_iam_/, 'iam:*'],
  [/^aws_lambda_/, 'lambda:*'],
  [/^aws_ecs_/, 'ecs:*'],
  [/^aws_ecr_/, 'ecr:*'],
  [/^aws_rds_|^aws_db_/, 'rds:*'],
  [/^aws_cloudfront_/, 'cloudfront:*'],
  [/^aws_route53_/, 'route53:*'],
  [/^aws_secretsmanager_/, 'secretsmanager:*'],
  [/^aws_ssm_/, 'ssm:*'],
  [/^aws_dynamodb_/, 'dynamodb:*'],
  [/^aws_sqs_/, 'sqs:*'],
  [/^aws_sns_/, 'sns:*'],
  [/^aws_(vpc|subnet|security_group|internet_gateway|nat_gateway|route_table|eip|instance|lb|alb)/, 'ec2:*'],
  [/^aws_lb|^aws_alb/, 'elasticloadbalancing:*'],
  [/^aws_cloudwatch_/, 'cloudwatch:*'],
  [/^aws_kms_/, 'kms:*'],
  [/^aws_acm_/, 'acm:*'],
  [/^aws_apigateway|^aws_api_gateway/, 'apigateway:*'],
];

/** Concrete action per wildcard, since simulate-principal-policy needs real action names. */
const REPRESENTATIVE: Record<string, string> = {
  's3:*': 's3:CreateBucket', 'iam:*': 'iam:CreateRole', 'lambda:*': 'lambda:CreateFunction', 'ecs:*': 'ecs:CreateService',
  'ecr:*': 'ecr:CreateRepository', 'rds:*': 'rds:CreateDBInstance', 'cloudfront:*': 'cloudfront:CreateDistribution',
  'route53:*': 'route53:ChangeResourceRecordSets', 'secretsmanager:*': 'secretsmanager:CreateSecret', 'ssm:*': 'ssm:PutParameter',
  'dynamodb:*': 'dynamodb:CreateTable', 'sqs:*': 'sqs:CreateQueue', 'sns:*': 'sns:CreateTopic', 'ec2:*': 'ec2:CreateVpc',
  'elasticloadbalancing:*': 'elasticloadbalancing:CreateLoadBalancer', 'cloudwatch:*': 'cloudwatch:PutMetricAlarm',
  'kms:*': 'kms:CreateKey', 'acm:*': 'acm:RequestCertificate', 'apigateway:*': 'apigateway:POST', 'cloudformation:*': 'cloudformation:CreateStack',
};

function scan(repo: Repo): Signal[] {
  const out: Signal[] = [];
  for (const f of repo.files) {
    const env = envOfPath(f.path) ?? '';
    for (const [m, line] of matches(f, /arn:aws:iam::(\d{12}):role\/([\w+=,.@\/-]+)/)) {
      out.push(sig(ID, 'role', m[0], ev(repo, f, line), { account: m[1], env }));
      out.push(sig(ID, 'account', m[1], ev(repo, f, line), { env }));
    }
    for (const [m, line] of matches(f, /arn:aws:[a-z0-9-]+:[a-z0-9-]*:(\d{12}):/)) out.push(sig(ID, 'account', m[1], ev(repo, f, line), { env }));
    if (isWorkflow(f.path) && /aws-actions\/configure-aws-credentials/.test(f.content)) {
      out.push(sig(ID, 'oidc-auth', f.path, ev(repo, f, 1)));
      for (const [m, line] of matches(f, /role-to-assume:\s*['"]?([^'"\s]+)/)) if (!m[1].startsWith('arn:')) out.push(sig(ID, 'role-ref', m[1], ev(repo, f, line)));
      for (const [m, line] of matches(f, /aws-region:\s*['"]?([a-z]{2}-[a-z]+-\d)/)) out.push(sig(ID, 'region', m[1], ev(repo, f, line)));
    }
    if (isTf(f.path) || isTfvars(f.path)) {
      for (const [m, line] of matches(f, /^\s*resource\s+"(aws_[a-z0-9_]+)"/m)) out.push(sig(ID, 'tf-resource', m[1], ev(repo, f, line), { env }));
      for (const [m, line] of matches(f, /^\s*(?:aws_)?region\s*=\s*"([a-z]{2}-[a-z]+-\d)"/m)) out.push(sig(ID, 'region', m[1], ev(repo, f, line)));
      for (const [m, line] of matches(f, /backend\s+"s3"\s*\{[^}]*?bucket\s*=\s*"([^"]+)"/s)) out.push(sig(ID, 'state-bucket', m[1], ev(repo, f, line)));
      for (const [m, line] of matches(f, /resource\s+"aws_ssm_parameter"[^{]*\{[^}]*?name\s*=\s*"([^"$]+)"/s)) out.push(sig(ID, 'ssm', m[1], ev(repo, f, line)));
      for (const [m, line] of matches(f, /resource\s+"aws_secretsmanager_secret"[^{]*\{[^}]*?name\s*=\s*"([^"$]+)"/s)) out.push(sig(ID, 'secretsmanager', m[1], ev(repo, f, line)));
    }
    if (/(^|\/)cdk\.json$/.test(f.path)) out.push(sig(ID, 'cdk', f.path, ev(repo, f, 1)));
    if (isShell(f.path) || isWorkflow(f.path)) {
      for (const [m, line] of matches(f, /aws\s+ssm\s+get-parameters?\b[^\n]*--names?\s+['"]?([\w\/.-]+)/)) out.push(sig(ID, 'ssm', m[1], ev(repo, f, line)));
      for (const [m, line] of matches(f, /aws\s+secretsmanager\s+get-secret-value\b[^\n]*--secret-id\s+['"]?([\w\/.+=@-]+)/)) out.push(sig(ID, 'secretsmanager', m[1], ev(repo, f, line)));
    }
  }
  return out;
}

function plan(ctx: PlanContext): Requirement[] {
  const s = ctx.signals.filter((x) => x.provider === ID);
  if (!s.length) return [];
  const out: Requirement[] = [];
  const changing = ctx.task.actions.some((a) => a !== 'read');
  const accounts = uniqBy(s.filter((x) => x.kind === 'account'), (x) => x.value).map((x) => x.value);
  const actions = [...new Set(s.filter((x) => x.kind === 'tf-resource').map((x) => TF_ACTIONS.find(([re]) => re.test(x.value))?.[1]).filter(Boolean) as string[])];
  const region = s.find((x) => x.kind === 'region')?.value;

  for (const acct of accounts.length ? accounts : ['<unknown-account>']) {
    if (actions.length || s.some((x) => x.kind === 'cdk')) {
      out.push(
        req({
          provider: ID,
          resource: `AWS account ${acct}`,
          permission: `deploy infra (${actions.length ? actions.join(', ') : 'CDK/CloudFormation'})`,
          why: 'terraform/CDK in the repos manages these services',
          severity: changing ? 'blocker' : 'nice',
          evidence: evidenceOf(s, (x) => x.kind === 'tf-resource' || x.kind === 'cdk' || x.value === acct),
          owner: { key: `aws:account:${acct}`, label: `Admin of AWS account ${acct}` },
          data: { account: acct, actions: actions.length ? actions : ['cloudformation:*'], check: 'simulate' },
          fix: {
            summary: 'Attach a scoped policy to my IAM user/role (or create an SSO permission set with it)',
            command: `aws iam put-user-policy --user-name {ME} --policy-name access-plan --policy-document '${JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions.length ? actions : ['cloudformation:*'], Resource: '*' }] })}'`,
          },
        }),
      );
    }
  }
  for (const role of uniqBy(s.filter((x) => x.kind === 'role'), (x) => x.value)) {
    out.push(
      req({
        provider: ID,
        resource: `IAM role ${role.value}`,
        permission: 'sts:AssumeRole',
        why: 'CI or scripts assume this role; reproducing runs locally needs it',
        severity: 'nice',
        evidence: evidenceOf(s, (x) => x.value === role.value),
        owner: { key: `aws:account:${role.meta?.account}`, label: `Admin of AWS account ${role.meta?.account}` },
        data: { role: role.value, actions: ['sts:AssumeRole'], resource: role.value, check: 'simulate' },
        fix: { summary: `Add me to the role's trust policy, or run the CI job for me` },
      }),
    );
  }
  const secrets = uniqBy(s.filter((x) => x.kind === 'ssm' || x.kind === 'secretsmanager'), (x) => x.value);
  if (secrets.length) {
    out.push(
      req({
        provider: ID,
        resource: `AWS ${region ?? ''} parameters/secrets`.replace('  ', ' '),
        permission: 'read secret values',
        why: `referenced: ${secrets.map((x) => x.value).join(', ')}`,
        severity: ctx.task.actions.includes('migrate') ? 'needed' : 'nice',
        evidence: secrets.map((x) => x.evidence).slice(0, 5),
        owner: { key: `aws:account:${accounts[0] ?? 'unknown'}`, label: `Admin of AWS account ${accounts[0] ?? '(unknown)'}` },
        data: { actions: ['ssm:GetParameter', 'secretsmanager:GetSecretValue'], check: 'simulate' },
        fix: { summary: 'Copy the values to the new location yourself, or grant me read on just these names' },
      }),
    );
  }
  return out;
}

async function whoami(ctx: Omit<CheckContext, 'identity'>): Promise<string | undefined> {
  const args = ['sts', 'get-caller-identity', '--output', 'json'];
  if (ctx.options.awsProfile) args.push('--profile', ctx.options.awsProfile);
  const r = await ctx.exec('aws', args, { timeoutMs: 20_000 });
  if (!r.ok) return undefined;
  try {
    return JSON.parse(r.stdout).Arn;
  } catch {
    return undefined;
  }
}

async function check(reqs: Requirement[], ctx: CheckContext): Promise<void> {
  const arn = ctx.identity.aws;
  if (!arn) {
    for (const r of reqs) r.detail = 'aws CLI not installed or not authenticated (`aws sts get-caller-identity` failed)';
    return;
  }
  const myAccount = arn.split(':')[4];
  for (const r of reqs) {
    const d = r.data as Record<string, any>;
    if (r.fix?.command) r.fix.command = r.fix.command.replaceAll('{ME}', arn.split('/').pop() ?? 'ME');
    if (d.account && d.account !== myAccount && !d.account.startsWith('<')) {
      r.status = 'missing';
      r.detail = `you are authenticated to account ${myAccount}, not ${d.account}`;
      continue;
    }
    const actions: string[] = (d.actions as string[]).map((a) => REPRESENTATIVE[a] ?? a);
    // simulate-principal-policy works for users/roles, not assumed-role sessions; convert if needed.
    const principal = arn.replace(/:sts::(\d+):assumed-role\/([^/]+)\/.*/, ':iam::$1:role/$2');
    const args = ['iam', 'simulate-principal-policy', '--policy-source-arn', principal, '--action-names', ...actions, '--output', 'json'];
    if (d.resource) args.push('--resource-arns', d.resource);
    if (ctx.options.awsProfile) args.push('--profile', ctx.options.awsProfile);
    const res = await ctx.exec('aws', args, { timeoutMs: 30_000 });
    if (!res.ok) {
      r.detail = `can't simulate policies (${firstLine(res.stderr)}); verify manually`;
      continue;
    }
    try {
      const results = JSON.parse(res.stdout).EvaluationResults ?? [];
      const denied = results.filter((x: any) => x.EvalDecision !== 'allowed').map((x: any) => x.EvalActionName);
      r.status = denied.length ? 'missing' : 'have';
      r.detail = denied.length ? `denied: ${denied.join(', ')}` : 'simulated: allowed';
    } catch {
      r.detail = 'unparseable simulate-principal-policy output';
    }
  }
}

export const aws: Provider = { id: ID, title: 'AWS', scan, plan, whoami, check };
