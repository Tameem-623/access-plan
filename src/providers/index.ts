import type { Provider } from '../types.ts';
import { aws } from './aws.ts';
import { dns } from './dns.ts';
import { gcp } from './gcp.ts';
import { github } from './github.ts';
import { saasProviders } from './saas.ts';

/** Registry. To add a system, write a Provider and append it here. */
export const providers: Provider[] = [github, gcp, aws, dns, ...saasProviders];
