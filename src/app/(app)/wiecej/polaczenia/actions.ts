"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { SOSNA_MAX_BYTES } from "@shared/sosna/parse.ts";
import { requireMember } from "@/lib/auth/session";
import { performSosnaUpload, type SosnaUploadOutcome } from "@/lib/sosna/upload";

// The Sosna Bank upload of Połączenia (sosna spec §4.3, §7). A Server Action is a public POST
// endpoint, so it checks the session itself and treats the file as untrusted; the size is checked
// again here although the browser refuses a file over 1 MB before sending (AC5).

/** FormData with one field, `file`. Returns the outcome; the account lines refresh on success. */
export async function uploadSosnaFile(formData: FormData): Promise<SosnaUploadOutcome> {
  await requireMember();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0 || file.size > SOSNA_MAX_BYTES) {
    return { kind: "not-sosna" };
  }
  const outcome = await performSosnaUpload(new Uint8Array(await file.arrayBuffer()), file.name);
  if (outcome.kind === "added") purgeClientCache();
  return outcome;
}
