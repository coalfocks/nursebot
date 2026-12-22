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
    const chestTitle = /\b(chest|cxr)\b/i.test(order);
    // Only match the requested site. The indication may mention an unrelated chest finding.
    const requestedChest = /^[\s:,-]*(?:(?:stat|routine|timed|urgent|location|site|please|obtain|a|an|get|order|perform|repeat|bedside|portable|ap|pa|and|lateral|single|one|two|1|2|views?|x[ -]?ray|xr|radiograph|of|the|now)[\s:,-]+)*(?:chest|cxr)\b/i;
    const genericTitle = /^(?:(?:stat|routine|timed|portable|ap) )*(?:x[ -]?ray|radiograph)$/i.test(order);
    return (chestTitle || (genericTitle && requestedChest.test(instructions)))
      && /\b(x[ -]?ray|radiograph|cxr|chest)\b/i.test(order)
      && !/\b(ct|mri|ultrasound)\b/i.test(order);
  }
  if (order === study || order.includes(study) || study.includes(order)) return true;
  return ['mri', 'ct', 'ultrasound', 'echocardiogram', 'echo', 'x-ray', 'xray'].some(
    term => order.includes(term) && study.includes(term));
}
