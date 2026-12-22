import {expect,it} from 'vitest';
import {ld05Groups,stageOrder} from './ld05Sequences';

it('assigns L&D in clinical order while leaving unrelated slots and partial sets alone',()=>{
  const mixed=['41','13','40','15','39'];
  expect(stageOrder(mixed)).toEqual(['39','13','40','15','41']);
  expect(mixed[0]).toBe('41');
  expect(stageOrder(['41','13','39'])).toEqual(['41','13','39']);
});
it('links only one complete sequence per school and student in the submitted group',()=>{
  const group=(student_id:string,school_id:string)=>[39,40,41,99].map(room_id=>({id:student_id+room_id,room_id,school_id,student_id}));
  const one=group('a','1'),two=group('b','1');
  expect(ld05Groups([...one,...two])).toEqual([{a:'a39',b:'a40',c:'a41'},{a:'b39',b:'b40',c:'b41'}]);
  expect(ld05Groups([one[0],one[1],two[2]])).toEqual([]);
  expect(ld05Groups([one[0],one[1],group('a','2')[2]])).toEqual([]);
  expect(ld05Groups([...one,one[0]])).toEqual([]);
});
