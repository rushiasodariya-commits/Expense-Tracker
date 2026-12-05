import type { Observation } from './model';

type Reply = {
  data: unknown;
  error: { code?: string; message: string } | null;
  status: number;
};
export type CaptureUploadProblem = 'access_denied' | 'network_error' | 'server_error' | 'missing_acknowledgement';

export async function uploadQueuedObservations(
  events: Observation[],
  send: (batch: Observation[]) => Promise<Reply>,
) {
  const acknowledged: string[] = [];
  const rejected: string[] = [];

  async function sendBatch(batch: Observation[]): Promise<CaptureUploadProblem | undefined> {
    const { data, error, status } = await send(batch);
    if (error?.code === 'P0001' && error.message === 'Invalid structured detection') {
      // PostgreSQL rolled back the batch. Isolate rejected events and retain
      // them locally so they cannot block other payments from syncing.
      if (batch.length === 1) {
        rejected.push(batch[0].id);
        return;
      }
      const middle = Math.floor(batch.length / 2);
      return await sendBatch(batch.slice(0, middle)) ?? await sendBatch(batch.slice(middle));
    }
    if (error) {
      if (status === 401 || status === 403 || error.code === '42501') return 'access_denied';
      return status === 0 ? 'network_error' : 'server_error';
    }
    const ids = new Set(Array.isArray(data) ? data : []);
    const accepted = batch.filter(event => ids.has(event.id)).map(event => event.id);
    acknowledged.push(...accepted);
    if (accepted.length < batch.length) return 'missing_acknowledgement';
  }

  const problem = events.length > 0 ? await sendBatch(events) : undefined;
  return { acknowledged, rejected, problem };
}
