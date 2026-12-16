export type ClinicalRoomTagRelation = { room_clinical_tags?: { labels: string[] } | null };

export const roomClinicalTags = (room: ClinicalRoomTagRelation): string[] => room.room_clinical_tags?.labels ?? [];

export const normalizeClinicalTag = (value: string) => value.replace(/\s+/g, ' ').trim();
export const clinicalTagKey = (value: string) => normalizeClinicalTag(value).toLowerCase();

export function clinicalTagOptions(rooms: ClinicalRoomTagRelation[]) {
  const labels = new Map<string, string>();
  for (const room of rooms) {
    for (const label of roomClinicalTags(room)) {
      const key = clinicalTagKey(label);
      if (!labels.has(key)) labels.set(key, label);
    }
  }
  return Array.from(labels.values()).sort((a, b) => a.localeCompare(b));
}

export function hasClinicalTag(room: ClinicalRoomTagRelation, key: string) {
  return !key || roomClinicalTags(room).some((label) => clinicalTagKey(label) === key);
}

export function formatClinicalTags(tags: string[]) {
  const labels = new Map<string, string>();
  for (const tag of tags) {
    const key = clinicalTagKey(tag);
    if (key && !labels.has(key)) labels.set(key, normalizeClinicalTag(tag));
  }
  return [...labels.values()].join(' · ') || null;
}
