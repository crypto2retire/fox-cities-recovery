"use client";
import { useEffect, useState } from 'react';
import type { BookingConfig, BookingInput, BookingSnapshot } from '@/lib/booking-contract';

const blank: BookingInput = { name:'',email:'',phone:'',address:'',city:'',state:'',zip:'',
  serviceId:'',date:'',time:'',notes:'',selectedItems:[],contactMethod:'email' };
export function QuoteBookingPanel({ quoteId, onConfirmed }: { quoteId: string; onConfirmed: () => void }) {
  const [config,setConfig] = useState<BookingConfig | null>(null);
  const [booking,setBooking] = useState<BookingSnapshot | null>(null);
  const [details,setDetails] = useState<BookingInput>(blank);
  const [slots,setSlots] = useState<string[] | null>(null);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const endpoint = '/api/quotes/' + quoteId + '/booking';
  useEffect(() => {
    let active = true;
    fetch(endpoint, { cache:'no-store' }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Scheduling could not be loaded.');
      if (!active) return;
      setConfig(data.config); setBooking(data.booking);
      setDetails({ ...blank, ...data.initial, ...data.booking.details,
        serviceId: data.booking.details?.serviceId || (data.config?.services.length === 1 ? data.config.services[0].id : '') });
    }).catch(error => { if (active) setError(error.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [endpoint]);

  function change<K extends keyof BookingInput>(key: K, value: BookingInput[K]) {
    setDetails(current => ({ ...current, [key]: value, ...(key !== 'time' ? { time:'' } : {}) }));
    if (key !== 'time') setSlots(null);
    setError('');
  }
  async function act(action: 'availability' | 'book' | 'retry') {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const body = action === 'retry' ? { action } : { action, details: { ...details, time: action === 'availability' ? '00:00' : details.time } };
      const response = await fetch(endpoint, { method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The appointment could not be confirmed.');
      if (action === 'availability') { setSlots(data.slots); setDetails(current => ({ ...current, time:'' })); }
      else {
        setBooking(data.booking);
        if (data.booking.state === 'confirmed') onConfirmed();
        if (data.booking.state === 'rejected') {
          setError(data.booking.error); setSlots(null); setDetails(current => ({...current,time:''}));
          const refreshed = await fetch(endpoint, {cache:'no-store'});
          if (refreshed.ok) setConfig((await refreshed.json()).config);
        }
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The appointment could not be confirmed.');
      // A lost POST response may hide a committed job. Recover the saved attempt
      // before allowing any edit or a different appointment.
      if (action !== 'availability') {
        try {
          const response = await fetch(endpoint, {cache:'no-store'});
          const data = await response.json();
          if (response.ok) {
            setBooking(data.booking); setConfig(data.config);
            if (data.booking.details) setDetails(data.booking.details);
            if (data.booking.state === 'confirmed') { setError(''); onConfirmed(); }
          } else {
            setBooking({state:'pending',details,receipt:null,error:'Check the saved booking before making changes.'});
          }
        } catch { setBooking({state:'pending',details,receipt:null,error:'Check the saved booking before making changes.'}); }
      }
    } finally { setBusy(false); }
  }
  const receipt = booking?.receipt;
  if (receipt && booking?.state === 'confirmed') return <section className="card !p-5 mb-4 border-green-200" aria-label="Appointment confirmation">
    <h2 className="text-lg font-semibold text-green-800">Appointment confirmed</h2>
    <p className="mt-2">{receipt.service} · {receipt.date} at {receipt.time} (business local time)</p>
    <p className="text-sm mt-1">Job #{receipt.jobId} · Confirmation {receipt.reference}</p>
    <p className="text-sm mt-2">Your contact details, service address, job description, and saved photos are included.</p>
    {receipt.cancellationPolicy && <p className="text-sm text-muted mt-2">{receipt.cancellationPolicy}</p>}
  </section>;

  return <section className="card !p-5 mb-4" aria-label="Online scheduling">
    <h2 className="text-lg font-semibold mb-2">Schedule online</h2>
    {loading ? <p role="status">Loading scheduling…</p> : booking?.state === 'pending' ? <div>
      <p className="text-sm mb-2">Your appointment is being confirmed. Your details and photos are saved. Check the same request before choosing another time.</p>
      <p className="text-sm mb-3">{booking.details?.date} at {booking.details?.time} (business local time)</p>
      <button type="button" className="btn-primary" disabled={busy} onClick={() => void act('retry')}>{busy ? 'Checking…' : 'Check booking confirmation'}</button>
    </div> : config ? <form onSubmit={event => { event.preventDefault(); void act('availability'); }} className="space-y-4">
      <p className="text-sm text-muted">Review the carried details, select the items being removed, then choose an available appointment. Times are in {config.timezone}.</p>
      <fieldset disabled={busy} className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-3">
          {(['name','email','phone','address','city','state','zip'] as const).map(key => <label key={key} className="text-sm font-medium">
            {{name:'Customer name',email:'Email',phone:'Phone',address:'Service street address',city:'City',state:'State',zip:'ZIP code'}[key]}
            <input required type={key==='email'?'email':key==='phone'?'tel':'text'} value={details[key]}
              maxLength={key==='address'?500:key==='email'?254:key==='phone'?40:key==='zip'?20:200}
              onChange={event => change(key,event.target.value)} className="block w-full mt-1 border rounded-lg p-2 font-normal" />
          </label>)}
          <label className="text-sm font-medium">Confirmation by
            <select value={details.contactMethod} onChange={event => change('contactMethod',event.target.value as 'email'|'phone')} className="select mt-1">
              <option value="email">Email</option><option value="phone">Phone call</option>
            </select>
          </label>
        </div>
        <label className="block text-sm font-medium">Service
          <select required value={details.serviceId} onChange={event => change('serviceId',event.target.value)} className="select mt-1">
            <option value="">Choose service</option>{config.services.map(service => <option key={service.id} value={service.id}>{service.name}</option>)}
          </select>
        </label>
        <div>
          <p className="text-sm font-medium mb-2">Items to remove</p>
          <p className="text-sm text-muted mb-2">Quantities help the business reserve enough time. Your photos stay attached.</p>
          <div className="max-h-64 overflow-auto border rounded-lg divide-y">
            {config.itemCatalog.map(item => <label key={item.id} className="flex items-center justify-between gap-3 p-2 text-sm">
              <span>{item.name}</span><input aria-label={item.name+' quantity'} type="number" min="0" max="100"
                value={details.selectedItems.find(selected=>selected.id===item.id)?.quantity ?? 0}
                onChange={event => change('selectedItems',[...details.selectedItems.filter(selected=>selected.id!==item.id),
                  ...(Number(event.target.value)>0?[{id:item.id,quantity:Number(event.target.value)}]:[])])}
                className="w-20 border rounded p-2" />
            </label>)}
          </div>
        </div>
        <label className="block text-sm font-medium">Additional appointment notes
          <textarea maxLength={2000} value={details.notes} onChange={event=>change('notes',event.target.value)} rows={2} className="block w-full mt-1 border rounded-lg p-2" />
        </label>
        <label className="block text-sm font-medium">Appointment date
          <input required type="date" value={details.date} onChange={event=>change('date',event.target.value)} className="block mt-1 border rounded-lg p-2" />
        </label>
        <button type="submit" className="btn-primary">{busy?'Checking…':'Find available times'}</button>
        {slots && <div aria-label="Available appointment times">
          {slots.length===0 ? <p role="status" className="text-sm">No available times on this date. Choose another date.</p> :
            <div className="flex flex-wrap gap-2">{slots.map(time=><button key={time} type="button" aria-pressed={details.time===time}
              onClick={()=>change('time',time)} className={'border rounded-lg px-3 py-2 '+(details.time===time?'bg-blue-700 text-white':'bg-white')}>{time}</button>)}</div>}
        </div>}
        {details.time && <div className="space-y-3">
          <p className="text-sm">Booking shares these details and your saved photos with the business you hired.</p>
          {config.cancellationPolicy && <p className="text-sm text-muted">{config.cancellationPolicy}</p>}
          <button type="button" className="btn-primary" onClick={()=>void act('book')}>{busy?'Booking…':'Confirm appointment'}</button>
        </div>}
      </fieldset>
    </form> : null}
    {error && <p role="alert" className="text-sm text-red-700 mt-3">{error}</p>}
  </section>;
}
