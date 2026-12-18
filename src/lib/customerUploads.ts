// Anonymous customer photo uploads for public request flows (custom builds and
// "Request a Quote" gallery requests). Photos go to the private
// `customer-uploads` bucket under the request's upload ref; the request is
// submitted with the upload key that proves it owns them (see
// customerUploadRefs.ts and 20261125120000_bind_customer_photos_to_requests.sql).
import { supabase } from './supabase'
import { CUSTOMER_UPLOADS_BUCKET, customerUploadObjectName, customerUploadRef, newUploadKey } from './customerUploadRefs'

// The bucket is private: visitors cannot read uploads back, so a flow previews
// each file it uploaded from a local object URL.
const localPreviews = new Map<string, string>()

export function previewUrl(path: string | null | undefined): string | null {
  return path ? localPreviews.get(path) ?? null : null
}

// One upload session per request: its photos go under the session's upload
// ref, and the request is submitted with the key.
export type UploadSession = { key: string; ref: Promise<string> }

export function newUploadSession(): UploadSession {
  const key = newUploadKey()
  return { key, ref: customerUploadRef(key) }
}

export async function uploadImage(shopId: string, session: UploadSession, file: File): Promise<string | null> {
  const path = customerUploadObjectName(shopId, await session.ref, file)
  if (!path) return null
  const { error } = await supabase.storage.from(CUSTOMER_UPLOADS_BUCKET).upload(path, file, { upsert: false, contentType: file.type })
  if (error) return null
  localPreviews.set(path, URL.createObjectURL(file))
  return path
}
