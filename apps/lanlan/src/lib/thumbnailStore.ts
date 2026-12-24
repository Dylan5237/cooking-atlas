// Private thumbnails only. Keys are [restaurant/member scope, immutable photo ID].
export const THUMBNAIL_LIMIT = 100_000_000
let opening: Promise<IDBDatabase> | undefined

function database() {
  if (opening) return opening
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('lanlan-thumbnails', 1)
    request.onupgradeneeded = () => {
      const photos = request.result.createObjectStore('photos')
      photos.createIndex('recent', ['used', 'size'])
      photos.createIndex('owner', 'owner')
      request.result.createObjectStore('meta')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); opening = undefined }
      db.onclose = () => { opening = undefined }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  })
  opening.catch(() => { opening = undefined })
  return opening
}

async function transaction(run: (photos: IDBObjectStore, meta: IDBObjectStore) => void) {
  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['photos', 'meta'], 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    run(tx.objectStore('photos'), tx.objectStore('meta'))
  })
}

export async function readThumbnail(owner: string, id: string) {
  let generation = 0
  let blob: Blob | undefined
  await transaction((photos, meta) => {
    const version = meta.get(owner)
    version.onsuccess = () => { generation = version.result ?? 0 }
    const key = [owner, id]
    const item = photos.get(key)
    item.onsuccess = () => {
      if (!item.result) return
      blob = item.result.blob
      photos.put({ ...item.result, used: Date.now() }, key)
    }
  })
  return { generation, blob }
}

export async function writeThumbnail(owner: string, id: string, generation: number, blob: Blob) {
  if (!blob.size || blob.size > THUMBNAIL_LIMIT || !blob.type.startsWith('image/')) return
  await transaction((photos, meta) => {
    const key = [owner, id]
    const version = meta.get(owner)
    const existing = photos.getKey(key)
    const total = meta.get('bytes')
    total.onsuccess = () => {
      // A logout in any tab invalidates all outstanding downloads for this identity.
      if ((version.result ?? 0) !== generation || existing.result) return
      let bytes = (total.result ?? 0) + blob.size
      const save = () => {
        photos.put({ owner, blob, size: blob.size, used: Date.now() }, key)
        meta.put(bytes, 'bytes')
      }
      if (bytes <= THUMBNAIL_LIMIT) return save()
      const oldest = photos.index('recent').openKeyCursor()
      oldest.onsuccess = () => {
        const cursor = oldest.result
        if (!cursor || bytes <= THUMBNAIL_LIMIT) return save()
        bytes -= (cursor.key as number[])[1]
        photos.delete(cursor.primaryKey)
        cursor.continue()
      }
    }
  })
}

export async function clearThumbnails(owner: string) {
  await transaction((photos, meta) => {
    const version = meta.get(owner)
    version.onsuccess = () => meta.put((version.result ?? 0) + 1, owner)
    const total = meta.get('bytes')
    let bytes = 0
    total.onsuccess = () => { bytes = total.result ?? 0 }
    const items = photos.index('owner').openCursor(owner)
    items.onsuccess = () => {
      const cursor = items.result
      if (!cursor) { meta.put(Math.max(0, bytes), 'bytes'); return }
      bytes -= cursor.value.size
      cursor.delete()
      cursor.continue()
    }
  })
}
