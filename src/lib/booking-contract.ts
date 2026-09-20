// Shared, credential-free booking types and input validation.
export class BookingError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export interface JobDetails { address: string; city: string; state: string; zip: string }
export interface BookingInput extends JobDetails {
  serviceId: string; date: string; time: string;
  name: string; email: string; phone: string; notes: string;
  selectedItems: { id: string; quantity: number }[];
  contactMethod: 'email' | 'phone';
}
export interface HubDestination { origin: string; companySlug: string }
export interface HubPayload extends BookingInput {
  requestId: string; externalEstimateId: string; photos: string[];
}
export interface BookingReceipt {
  success: true; reference: string; jobId: number; date: string; time: string;
  service: string; cancellationPolicy: string;
  estimate: { cubicYards: number; durationMinutes: number };
}
export interface BookingSnapshot {
  state: 'pending' | 'confirmed' | 'rejected' | null;
  details: BookingInput | null; receipt: BookingReceipt | null; error: string | null;
}
export interface BookingConfig {
  enabled: boolean; timezone: string; cancellationPolicy: string;
  services: { id: string; name: string }[];
  itemCatalog: { id: string; name: string; cubicYards: number }[];
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BookingError(400, 'Invalid booking details.');
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new BookingError(400, 'Enter a valid ' + label + '.');
  }
  return value.trim();
}
export function parseJobDetails(raw: unknown): JobDetails {
  const data = record(raw ?? {});
  return {
    address: text(data.address, 'street address', 500, false),
    city: text(data.city, 'city', 120, false),
    state: text(data.state, 'state', 120, false),
    zip: text(data.zip, 'ZIP code', 20, false),
  };
}
export function parseBookingInput(raw: unknown): BookingInput {
  const data = record(raw);
  const allowed = ['serviceId','date','time','name','email','phone','address','city','state','zip','notes','selectedItems','contactMethod'];
  if (Object.keys(data).some(key => !allowed.includes(key))) throw new BookingError(400, 'Unsupported booking details.');
  const address = parseJobDetails(data);
  if (!address.address || !address.city || !address.state || !/^\d{5}(?:-\d{4})?$/.test(address.zip)) {
    throw new BookingError(400, 'Enter the complete service address and ZIP code.');
  }
  const date = text(data.date, 'date', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10) !== date) throw new BookingError(400, 'Choose a valid appointment date.');
  const time = text(data.time, 'time', 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new BookingError(400, 'Choose an available appointment time.');
  const email = text(data.email, 'email address', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BookingError(400, 'Enter a valid email address.');
  let phone = text(data.phone, 'phone number', 40).replace(/[\s().-]/g, '');
  if (/^\d{10}$/.test(phone)) phone = '+1' + phone;
  else if (/^1\d{10}$/.test(phone)) phone = '+' + phone;
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new BookingError(400, 'Enter a valid phone number.');
  if (data.contactMethod !== 'email' && data.contactMethod !== 'phone') throw new BookingError(400, 'Choose email or phone contact.');
  if (!Array.isArray(data.selectedItems) || !data.selectedItems.length || data.selectedItems.length > 100) {
    throw new BookingError(400, 'Select the items being removed so the business can reserve enough time.');
  }
  const selectedItems = data.selectedItems.map(item => {
    const entry = record(item);
    if (Object.keys(entry).some(key => key !== 'id' && key !== 'quantity') ||
        !Number.isInteger(entry.quantity) || Number(entry.quantity) < 1 || Number(entry.quantity) > 100) {
      throw new BookingError(400, 'Enter a valid item quantity.');
    }
    return { id: text(entry.id, 'item', 120), quantity: Number(entry.quantity) };
  });
  if (new Set(selectedItems.map(item => item.id)).size !== selectedItems.length) throw new BookingError(400, 'An item may only be selected once.');
  return { ...address, serviceId: text(data.serviceId, 'service', 120), date, time,
    name: text(data.name, 'name', 200), email, phone, notes: text(data.notes, 'notes', 2000, false),
    selectedItems, contactMethod: data.contactMethod };
}
