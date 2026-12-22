import { expect,it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { StudySnapshot } from './StudySnapshot';
import { displayedImagingReport, openingSnapshot, snapshotForReport } from '../lib/studySnapshot';
import type { ImagingStudy } from '../lib/types';

const report="No infiltrate or pulmonary edema.";
it('requires the actual report, room and versioned timing, never replaces uploads or attaches to new or pending studies',()=>{
  const study = {status:'Completed',report,roomId:63} as ImagingStudy;
  expect(openingSnapshot(63,study,360)?.url).toMatch(/^\/teaching-scans\/[a-f0-9-]+\.jpg$/);
  expect(openingSnapshot(63,study)).toBeNull();
  expect(snapshotForReport(62,report)).toBeNull();
  expect(snapshotForReport(63,report+' Additional findings.')).toBeNull();
  for (const over of [{status:'Pending'},{roomId:62},{assignmentId:'another'},{overrideScope:'assignment'},{images:[{id:'x',url:'/upload'}]}]) {
    expect(openingSnapshot(63,{...study,...over} as ImagingStudy,360)).toBeNull();
  }
});
it('opens a captioned image and closes it without disclosing the impression',()=>{
  const frame=snapshotForReport(63,report)!;
  render(<StudySnapshot frame={frame}/>);
  fireEvent.click(screen.getByRole('button',{name:/Enlarge Chest/}));
  const dialog=screen.getByRole('dialog');
  expect(dialog.textContent).toContain('Synthetic snapshot');
  expect(dialog.textContent).not.toMatch(/infiltrate|edema|patient|MRN|2026/);
  fireEvent.click(screen.getByRole('button',{name:'Close snapshot'}));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('leaves unrelated films and new learner reports alone even if their modality matches',()=>{
  const report='Exam: Chest X-ray, portable.\nIndication: Fever.\nFindings: Normal.';
  const study={roomId:49,status:'Completed',report} as ImagingStudy;
  expect(displayedImagingReport(49,study,15)).toBe(report);
  expect(displayedImagingReport(49,{...study,assignmentId:'test'},15)).toBe(report);
  expect(displayedImagingReport(49,study)).toBe(report);
});
