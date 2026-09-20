import assert from 'node:assert/strict';
import test from 'node:test';
import { hubRequest, HubRejection } from '../src/lib/hub-booking';
for (const message of ['That time was just booked. Please choose another slot.', 'That time is no longer available. Please choose another slot.', 'That date is outside the current scheduling window']) {
  test('a definitive slot rejection allows reselection: ' + message, async () => {
    await assert.rejects(hubRequest({origin:'https://hub.example.com',companySlug:'test-company'}, '/api/booking', {}, async () => Response.json({error:message},{status:409})), HubRejection);
  });
}
test('unknown conflicts remain uncertain', async () => {
  await assert.rejects(hubRequest({origin:'https://hub.example.com',companySlug:'test-company'}, '/api/booking', {}, async () => Response.json({error:'Request identity conflict'},{status:409})), error => !(error instanceof HubRejection));
});
