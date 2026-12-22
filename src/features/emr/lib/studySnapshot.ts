import type { ImagingStudy } from './types';

// Match an already visible, authored report. This index never decides study access.
// A changed report or different room fails closed instead of guessing by modality.
const frames: Record<string, [string, string]> = {
  "43-516-sny491-1nms6fq": [
    "936ec16b-b8b",
    "Thoracic spine radiograph · Lateral"
  ],
  "44-566-eb9h5q-y090v3": [
    "4b2e4e0d-3ad",
    "Pelvis and hips · AP"
  ],
  "45-385-spgxgc-1gcno9f": [
    "b7c22156-a97",
    "Chest radiograph · PA"
  ],
  "24-456-13vb7lc-17nog7l": [
    "75c9aa6f-cb1",
    "Chest radiograph · PA"
  ],
  "26-519-1y6slhd-c0tim4": [
    "8625ca70-2ad",
    "Gallbladder ultrasound · Longitudinal view"
  ],
  "27-435-1lf1k9s-bdb8zz": [
    "b7ed5842-20b",
    "Chest radiograph · PA"
  ],
  "78-414-f4x5nd-q8tqnm": [
    "d9074b2a-f68",
    "Right hand radiograph · PA"
  ],
  "79-709-qqekch-teib3c": [
    "1c96aac9-200",
    "CT abdomen · Axial"
  ],
  "80-914-1g907qr-4g78kk": [
    "aa6c3fe4-653",
    "Transthoracic echo · Apical four-chamber view"
  ],
  "54-508-1crpaq4-nh8hc5": [
    "da9eb401-cf6",
    "Chest radiograph · PA"
  ],
  "34-934-hpzrgb-1w2s64": [
    "d3aa9faa-254",
    "Right upper quadrant ultrasound · Grayscale"
  ],
  "58-648-ymhp5g-9qjept": [
    "fd20ce3e-760",
    "Renal ultrasound · Longitudinal view"
  ],
  "59-545-1cxdfa9-1ai9oog": [
    "5e355a2b-ad2",
    "Chest radiograph · AP"
  ],
  "51-547-jhbje7-pa29n2": [
    "b7c22156-a97",
    "Chest radiograph · PA"
  ],
  "51-663-1mrjt30-18o21hj": [
    "8625ca70-2ad",
    "Gallbladder ultrasound · Longitudinal view"
  ],
  "52-999-142wb9q-rime3t": [
    "a9e9cb3e-ea7",
    "CT abdomen · Axial"
  ],
  "53-586-bf8ytb-d6tnek": [
    "190e5f42-168",
    "CT pelvis · Axial"
  ],
  "85-405-imorzw-59nm2j": [
    "41cac895-4f3",
    "Chest radiograph · AP"
  ],
  "46-482-au550s-fy6ybl": [
    "c8595763-b33",
    "CT head · Axial"
  ],
  "49-569-zlsa4w-3u4ax3": [
    "3d980ec7-6cb",
    "Chest radiograph · AP"
  ],
  "81-348-6xyi1x-3n1ppm": [
    "41cac895-4f3",
    "Chest radiograph · AP"
  ],
  "83-851-1ps87dm-iqbvxh": [
    "c12ff622-d8b",
    "Transvaginal ultrasound · Sagittal view"
  ],
  "84-456-1sqkx21-jri2u6": [
    "3799b915-56c",
    "Right lower leg radiograph · AP"
  ],
  "62-52-15tlsci-72cg3r": [
    "c8595763-b33",
    "CT head · Axial"
  ],
  "62-24-9m0zun-1bq1dlk": [
    "41cac895-4f3",
    "Chest radiograph · AP"
  ],
  "63-29-steu77-uxnii": [
    "41cac895-4f3",
    "Chest radiograph · AP"
  ],
  "64-34-eijoky-1n469ev": [
    "41cac895-4f3",
    "Chest radiograph · AP"
  ],
  "65-34-1dgiqno-1yu7a35": [
    "41cac895-4f3",
    "Chest radiograph · AP"
  ],
  "66-26-124igla-un63d3": [
    "5a1c4a6f-750",
    "Femur radiograph · Postoperative view"
  ],
  "29-34-eijoky-1n469ev": [
    "41cac895-4f3",
    "Chest radiograph · AP"
  ]
};

function reportKey(room:number,report:string) {
  const normalized=report.toLowerCase().replace(/\s+/g,'');
  let a=0,b=1;
  for (const ch of normalized) {
    a=(Math.imul(a,31)+ch.charCodeAt(0))>>>0;
    b=(Math.imul(b,131)+ch.charCodeAt(0))>>>0;
  }
  return [room,normalized.length,a.toString(36),b.toString(36)].join('-');
}

export function snapshotForReport(room?:number|null,report?:string|null) {
  if (!room || !report) return null;
  const frame=frames[reportKey(room,report)];
  return frame ? {url:'/teaching-scans/'+frame[0]+'.jpg',caption:frame[1]} : null;
}

export function openingSnapshot(room:number|null|undefined,study:ImagingStudy,minutes?:number) {
  if (!minutes || study.assignmentId || study.overrideScope==='assignment' || study.images?.length ||
      study.status?.toLowerCase()!=='completed' || (study.roomId && study.roomId!==room)) return null;
  return snapshotForReport(room,study.report);
}

// A published timing revision opts the original authored film into this display
// correction. An attempt started earlier receives no offset. Keep the original
// read intact for revision matching, instructor edits and old attempts.
export function displayedImagingReport(room:number|null|undefined,study:ImagingStudy,minutes?:number) {
  const original=study.report;
  if (!original || room!==49 || !minutes || study.assignmentId || study.overrideScope==='assignment'
      || (study.roomId!=null && study.roomId!==room) || study.status?.toLowerCase()!=='completed'
      || reportKey(room,original)!=='49-569-zlsa4w-3u4ax3') return original;
  return original.replace(/^Indication:[^\r\n]*/im,'Indication: Shortness of breath and bilateral leg swelling.');
}
