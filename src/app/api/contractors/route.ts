import { NextRequest, NextResponse } from 'next/server';
import { getContractors, addContractor } from '@/lib/data-store';
import { isAdminRequest } from '@/lib/auth';
import { DuplicateListingError } from '@/lib/listing-identity.mjs';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(await getContractors());
}

export async function POST(request: NextRequest) {
  const authorized = await isAdminRequest(request.headers.get('cookie'));
  if (!authorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    if (!body.id || !body.name || !body.category) {
      return NextResponse.json({ error: 'Missing required fields: id, name, category' }, { status: 400 });
    }
    const contractor = await addContractor(body);
    return NextResponse.json(contractor, { status: 201 });
  } catch (error) {
    if (error instanceof DuplicateListingError) {
      return NextResponse.json({ error: error.message, existing: error.listing }, { status: 409 });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }
    return NextResponse.json({ error: 'Unable to save listing.' }, { status: 500 });
  }
}
