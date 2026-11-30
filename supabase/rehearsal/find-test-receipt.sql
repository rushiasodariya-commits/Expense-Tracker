-- Run only in expense-tracker-rehearsal. Copy the resulting path into the local access check.
begin read only;

select object.name as rehearsal_receipt_path
from public.receipts receipt
join expense_private.owner_account enrolled on enrolled.user_id = receipt.user_id
join public.transactions entry on entry.id = receipt.transaction_id
  and entry.user_id = receipt.user_id
join storage.objects object on object.bucket_id = 'expense-receipts'
  and object.name = receipt.user_id::text || '/' || receipt.id::text || '.jpg'
where receipt.name = 'pwa-192x192.jpg'
  and receipt.uploaded = 1
  and receipt.removed = 0
  and entry.note like 'Rehearsal online%';

rollback;
