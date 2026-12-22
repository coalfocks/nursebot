import { expect,it } from 'vitest';
import { imagingDisplayTime } from './imagingDisplayTime';
it('uses simulation offsets only when a completed study has a prior time',()=>{
  expect(imagingDisplayTime(false,true,360)).toBe('Completed · 6 hours ago');
  expect(imagingDisplayTime(false,true,15)).toBe('Completed · 15 minutes ago');
  expect(imagingDisplayTime(false,true,61)).toBe('Completed · 1 hour 1 minute ago');
  expect(imagingDisplayTime(false,true)).toBe('Completed');
  expect(imagingDisplayTime(false,false,360)).toBe('Pending');
  expect(imagingDisplayTime(true,true,360)).toBe('Current');
  expect(imagingDisplayTime(true,false)).toBe('Current');
});
