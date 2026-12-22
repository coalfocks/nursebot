// Match the requested anatomy, not just the X-ray modality. Generic X-ray
// orders carry the requested body site in their instructions.
export function isChestFilm(name: string) {
  return /\b(chest|cxr)\b/i.test(name) && !/\b(ct|mri|ultrasound)\b/i.test(name);
}

export function imagingOrderMatchesStudy(orderName: string, studyName: string, instructions = '') {
  const order = orderName.trim().toLowerCase();
  const study = studyName.trim().toLowerCase();
  if (!order || !study) return false;
  if (isChestFilm(study)) {
    return /\b(chest|cxr)\b/i.test(order + ' ' + instructions)
      && /\b(x[ -]?ray|radiograph|cxr|chest)\b/i.test(order)
      && !/\b(ct|mri|ultrasound|wrist|ankle|knee|hand|foot|hip|pelvis|shoulder|elbow|spine|abdomen)\b/i.test(order);
  }
  if (order === study || order.includes(study) || study.includes(order)) return true;
  return ['mri', 'ct', 'ultrasound', 'echocardiogram', 'echo', 'x-ray', 'xray'].some(
    term => order.includes(term) && study.includes(term));
}
