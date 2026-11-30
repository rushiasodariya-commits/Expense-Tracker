import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usePlanningAction } from '../lib/planning/usePlanningAction';
import { useOwnerStore } from '../lib/ownerPreferences';
import { backendConfigured } from '../lib/supabase/client';
import { powerSync } from '../lib/powersync/db';
import { downloadReceipt, insertReceipt, localReceipt, prepareReceipt, receiptsFor, removeReceipt, uploadReceipt, type Receipt } from '../lib/planning/receipts';

function ReceiptImage({ owner, receipt, enlarged }: { owner: string; receipt: Receipt; enlarged: boolean }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let active = true;
    let object = '';
    void localReceipt(owner,receipt.id).then(blob => {
      if (blob && active) { object=URL.createObjectURL(blob); setUrl(object); }
    }).catch(() => {});
    return () => { active=false; if (object) URL.revokeObjectURL(object); };
  },[owner,receipt.id,receipt.has_local]);
  return url ? <img className={enlarged ? 'max-h-[60dvh] w-full object-contain rounded-xl mt-2' : 'w-16 h-16 object-cover rounded-xl mt-1'} src={url} alt={receipt.name} /> : null;
}

export default function ReceiptAttachments({ transaction }: { transaction: string }) {
  const owner = useOwnerStore(state => state.owner);
  const action = usePlanningAction();
  const { data = [], isError } = useQuery({ queryKey:['receipts',owner,transaction], queryFn:() => receiptsFor(owner,transaction) });
  const [pending,setPending] = useState<File>();
  const [confirm,setConfirm] = useState('');
  const [enlarged,setEnlarged] = useState('');
  const [upload,setUpload] = useState('');
  return <section className="phase-card">
    <h2>Receipts</h2>
    <p className="phase-muted">Images stay on this device unless you choose private upload. Copies are compressed and image metadata is stripped.</p>
    <label className="block mt-2">Receipt image<input className="phase-field" type="file" accept="image/jpeg,image/png,image/webp" disabled={action.busy} onChange={e => {
      setPending(e.target.files?.[0]); e.target.value='';
    }} /></label>
    {pending && <div className="phase-actions"><span>{pending.name}</span><button className="phase-chip" disabled={action.busy} onClick={() => void action.run(async () => {
      const image=await prepareReceipt(pending);
      await powerSync.writeTransaction(tx => insertReceipt(tx,owner,transaction,crypto.randomUUID(),image));
      setPending(undefined);
    },'Receipt attached on this device.')}>Attach receipt</button><button className="phase-chip" onClick={() => setPending(undefined)}>Cancel attachment</button></div>}
    {isError && <p role="alert">Receipts could not be loaded.</p>}
    {data.filter(row => !row.removed || row.uploaded).map(row => <div key={row.id} className="phase-list-line">
      <strong>{row.name}</strong>
      <p className="phase-muted">{row.removed ? 'Private storage removal pending' : row.uploaded===1 ? 'Private copy uploaded' : row.uploaded===-1 ? 'Upload pending or failed' : row.has_local ? 'On this device' : 'File unavailable on this device'}</p>
      {row.has_local && !row.removed && <ReceiptImage owner={owner} receipt={row} enlarged={enlarged===row.id} />}
      <div className="phase-actions">
        {row.has_local && !row.removed && <button className="phase-chip" onClick={()=>setEnlarged(enlarged===row.id?'':row.id)}>{enlarged===row.id?'Close image preview':'Preview receipt'}</button>}
        {!row.removed && row.uploaded!==1 && backendConfigured && row.has_local && <button className="phase-chip" disabled={action.busy} onClick={() => setUpload(row.id)}>
          {row.uploaded===-1?'Retry private upload':'Upload privately'}</button>}
        {backendConfigured && !row.has_local && row.uploaded===1 && !row.removed && <button className="phase-chip" disabled={action.busy} onClick={() => void action.run(() => downloadReceipt(owner,row.id),'Receipt downloaded to this device.')}>Download private receipt</button>}
        {!row.removed && <button className="phase-chip" disabled={action.busy} onClick={() => setConfirm(row.id)}>Remove receipt</button>}
        {!!row.removed && !!row.uploaded && backendConfigured && <button className="phase-chip" disabled={action.busy} onClick={() => void action.run(() => removeReceipt(owner,row.id),'Receipt removed.')}>Retry private removal</button>}
      </div>
      {confirm===row.id && <div className="phase-actions"><span>Remove this image from the transaction?</span>
        <button className="phase-chip" onClick={() => setConfirm('')}>Cancel</button><button className="phase-chip" disabled={action.busy} onClick={() => void action.run(async()=>{
          setConfirm(''); try { await removeReceipt(owner,row.id); } finally { setEnlarged(''); }
        },'Receipt removed.')}>Confirm receipt removal</button></div>}
      {upload===row.id && <div className="phase-actions"><span>Upload this image to your private workspace storage?</span>
        <button className="phase-chip" onClick={() => setUpload('')}>Cancel</button><button className="phase-chip" disabled={action.busy} onClick={() => void action.run(async()=>{
          setUpload(''); await uploadReceipt(owner,row.id);
        },'Private receipt uploaded.')}>Confirm private upload</button></div>}
    </div>)}
    {action.status && <p role="status">{action.status}</p>}
  </section>;
}
