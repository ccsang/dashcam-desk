import type { UsageIdentity, UsageTrigger } from '../telemetry/schema.ts';

export interface ReviewExportJob {
  requestId: string;
  caseId: string;
  revision: number;
  materialHash: string;
  background: boolean;
  startedAt: number;
  status: 'running' | 'complete' | 'failed' | 'interrupted';
  usage?: UsageIdentity;
  trigger?: UsageTrigger;
  retryOf?: string;
  stage: string;
  label: string;
  exportId?: string;
}
