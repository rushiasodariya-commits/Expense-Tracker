import { describe, expect, it, vi } from 'vitest';
import type { Observation } from './model';
import { uploadQueuedObservations } from './upload';

const stamp = '2026-12-04T11:00:00Z';
const event = (number: number): Observation => ({
  id: String(number).padStart(64, 'a'), capture_key: String(number).padStart(64, 'b'),
  source: 'com.snapwork.hdfc', posted_at: stamp, detected_at: stamp,
  direction: 'incoming', kind: 'payment', status: 'unknown', debit: false, confidence: 65,
  amount_cents: 12550, party: 'Sample Sender', account_suffix: '1234', reference: null,
  original_reference: null, occurred_on: null, occurred_at: null,
});
const ids = (batch: Observation[]) => batch.map(row => row.id);
const acknowledged = (batch: Observation[]) => ({ data: ids(batch), error: null, status: 200 });
const invalid = { data: null, error: { code: 'P0001', message: 'Invalid structured detection' }, status: 400 };

describe('uploading the encrypted capture queue', () => {
  it('isolates one rejected row and acks the surrounding payments', async () => {
    const [head, rejected, tail] = [event(1), event(2), event(3)];
    const send = vi.fn(async batch => batch.includes(rejected) ? invalid : acknowledged(batch));
    const result = await uploadQueuedObservations([head, rejected, tail], send);
    expect(result).toEqual({ acknowledged: ids([head, tail]), rejected: ids([rejected]), problem: undefined });
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('keeps the unacknowledged part of a successful reply for retry', async () => {
    const [head, tail] = [event(1), event(2)];
    const result = await uploadQueuedObservations([head, tail], async () => ({
      data: [head.id, 'unrelated'], error: null, status: 200,
    }));
    expect(result).toEqual({ acknowledged: [head.id], rejected: [], problem: 'missing_acknowledgement' });
  });

  it.each([
    [403, '42501', 'access_denied'],
    [0, '', 'network_error'],
    [503, '', 'server_error'],
  ] as const)('does not split a batch for HTTP %s', async (status, code, problem) => {
    const send = vi.fn(async () => ({ data: null, error: { code, message: 'Synthetic failure' }, status }));
    expect(await uploadQueuedObservations([event(1), event(2)], send)).toEqual({ acknowledged: [], rejected: [], problem });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('preserves successful acknowledgements if a later split fails', async () => {
    const [head, tail] = [event(1), event(2)];
    const result = await uploadQueuedObservations([head, tail], async batch => {
      if (batch.length > 1) return invalid;
      if (batch[0] === head) return acknowledged(batch);
      return { data: null, error: { message: 'Connection lost' }, status: 0 };
    });
    expect(result).toEqual({ acknowledged: [head.id], rejected: [], problem: 'network_error' });
  });
});
