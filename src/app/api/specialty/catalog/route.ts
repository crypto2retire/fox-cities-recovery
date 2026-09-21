import {
  authorizeSpecialty,
  specialtyResponse,
} from "@/lib/specialty-service-auth";
import { specialtyCatalog } from "@/lib/specialty-estimator-client";
export async function GET(request: Request) {
  return specialtyResponse(async () => {
    authorizeSpecialty(request, false);
    return specialtyCatalog();
  });
}
