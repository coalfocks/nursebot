import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import AdminStudents from './AdminStudents';
import { reportFor } from '../lib/studentReport';

const ctx = vi.hoisted(() => ({ school:'north', from:vi.fn() }));
vi.mock('../stores/authStore', () => ({ useAuthStore:()=>({profile:{id:'admin',role:'school_admin',school_id:ctx.school},user:{id:'admin'},activeSchoolId:'other'}) }));
vi.mock('../lib/supabase', () => ({supabase:{from:ctx.from}}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({children}:{children:ReactNode})=><>{children}</> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({default:()=>null}));
vi.mock('../components/admin/BulkUserUpload', () => ({default:()=>null}));
const person=(id:string)=>({id,full_name:'Learner '+id,role:'student',school_id:'north'});
const attempt=(id:string,student='A')=>({
  id,student_id:student,school_id:'north',room:{room_number:id},is_sandbox:false,status:'completed',
  completed_at:'2026-12-15T13:00:00Z',created_at:'2026-12-14T12:00:00Z',feedback_status:'completed',
  communication_score:0,mdm_score:4,technical_incomplete:false,
  feedback_debrief:{strengths:[{text:'Confirmed follow-up for '+student+'.'}],improvements:['State the reassessment time.']},
});
afterEach(()=>{ctx.school='north';vi.restoreAllMocks();vi.unstubAllGlobals()});
it('shows every attempt and calculates only saved component scores, preserving zero',()=>{
  const rows=[attempt('201'),{...attempt('202'),communication_score:3,mdm_score:null},
    {...attempt('203'),technical_incomplete:true,communication_score:null,mdm_score:null},{...attempt('204'),status:'assigned'},
    {...attempt('205'),feedback_status:'failed',mdm_score:null,communication_score:null}];
  const r=reportFor(person('A'),rows);
  expect(r.cases).toHaveLength(5);
  expect(r.communication).toEqual({mean:1.5,n:2});
  expect(r.reasoning).toEqual({mean:4,n:1});
  expect(r.completed).toBe(4);
  expect(r.strengths).toHaveLength(1);
  expect(r.cases.map(c=>c.label)).toEqual(expect.arrayContaining(['No score assigned','Assigned','Feedback unavailable']));
  expect(reportFor(person('A'),[]).communication.mean).toBeNull();
});
it('uses saved room numbers and finalized scores even when an incomplete flag is stale',()=>{
  const r=reportFor(person('A'),[
    {...attempt('204'),saved_number:' 201 ',technical_incomplete:true},
    {...attempt('205'),saved_number:'  ',feedback_status:'failed',communication_score:5,mdm_score:1},
    {...attempt('206'),feedback_status:'processing',communication_score:3,mdm_score:1},
    {...attempt('207'),status:'in_progress'},
  ]);
  expect(r.cases[0]).toMatchObject({room:'Room 201',communication:0,reasoning:4,label:'Completed'});
  expect(r.cases[1]).toMatchObject({room:'Room 205',communication:5,reasoning:1,label:'Feedback unavailable'});
  expect(r.cases[2]).toMatchObject({communication:3,reasoning:1,label:'Feedback pending'});
  expect(r.cases[3]).toMatchObject({communication:null,reasoning:null});
  expect(r.communication).toEqual({mean:0,n:1});
  expect(r.reasoning).toEqual({mean:4,n:1});
  expect(r.strengths).toHaveLength(1);
  expect(r.strengths[0]).toMatchObject({count:1,room:'Room 201'});
  expect(r.improvements[0].count).toBe(1);
});
function fixture(fault=''){
  const seen:string[][]=[];
  ctx.from.mockImplementation((table:string)=>{
    let details=false;
    const q={select:(fields:string)=>{details=fields.includes('feedback_debrief');return q},order:()=>q,range:()=>q,
      eq:(field:string,value:string)=>{if(field==='school_id')expect(value).toBe('north');return q},
      in:(field:string,values:string[])=>{if(field==='student_id')seen.push(values);return q},
      abortSignal:()=>{
        const data=table==='profiles'?[person('A'),person('B'),person('C')]:
          fault==='scores'?[attempt('210'),{...attempt('211'),saved_number:'210',communication_score:-1,mdm_score:9}]:
          !details?[attempt('210'),attempt('211','B'),attempt('212','C')]:
          fault==='foreign'?[{...attempt('210'),school_id:'other'}]:
          fault==='sandbox'?[{...attempt('210'),is_sandbox:true}]:
          fault==='missing'?[]:fault==='old'?[attempt('208')]:[attempt('210'),attempt('211','B')];
        return Promise.resolve({data,count:data.length,error:null});
      }};
    return q;
  });
  return seen;
}
const page=()=> <MemoryRouter><AdminStudents /></MemoryRouter>;
const select=async(id:string)=>fireEvent.click(await screen.findByRole('checkbox',{name:'Select Learner '+id}));
it('prints only selected students with separate case lists, then clears when changing schools',async()=>{
  const seen=fixture();
  const print=vi.fn();vi.stubGlobal('print',print);
  const view=render(page());await select('A');await select('B');
  fireEvent.click(screen.getByRole('button',{name:'Preview summaries (2)'}));
  const dialog=await screen.findByRole('dialog');
  await within(dialog).findByText('Confirmed follow-up for A.');
  expect(seen).toEqual([['A','B']]);
  const pages=within(dialog).getAllByRole('article');
  expect(pages).toHaveLength(2);
  expect(pages[0]).not.toHaveTextContent('Learner B');
  expect(pages[1]).not.toHaveTextContent('Room 210');
  expect(dialog).not.toHaveTextContent('Learner C');
  fireEvent.click(within(dialog).getByRole('button',{name:'Print or save PDF'}));expect(print).toHaveBeenCalledOnce();
  ctx.school='other';ctx.from.mockReturnValueOnce(undefined);view.rerender(page());
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
it('selects all filtered learners and clears selections on filter change',async()=>{
  fixture();render(page());
  await screen.findByRole('checkbox',{name:'Select Learner A'});
  fireEvent.click(screen.getByRole('button',{name:'Select all students (3)'}));
  expect(screen.getByRole('button',{name:'Preview summaries (3)'})).toBeEnabled();
  fireEvent.change(screen.getByPlaceholderText(/search/i),{target:{value:'Learner B'}});
  expect(screen.getByRole('button',{name:'Preview summaries (0)'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'Select all students (1)'}));
  expect(screen.getByRole('checkbox',{name:'Select Learner B'})).toBeChecked();
});
it.each(['foreign','missing','sandbox','old'])('blocks partial or invalid reports – %s',async fault=>{
  fixture(fault);render(page());await select('A');
  fireEvent.click(screen.getByRole('button',{name:'Preview summaries (1)'}));
  const dialog=await screen.findByRole('dialog');
  await within(dialog).findByRole('alert');
  expect(within(dialog).queryByRole('button',{name:'Print or save PDF'})).toBeNull();
});
it('distinguishes failed feedback from a completed review with no grade',()=>{
  const ungraded={...attempt('210'),communication_score:null,mdm_score:null,technical_incomplete:true};
  const r=reportFor(person('A'),[{...ungraded,feedback_status:'failed'},ungraded]);
  expect(r.cases.map(c=>c.label)).toEqual(['Feedback unavailable','No score assigned']);
  expect(r.communication.n).toBe(0);
  expect(r.strengths).toHaveLength(0);
});
it('uses the same valid score range on the roster and in print, including zero',async()=>{
  fixture('scores');render(page());await select('A');
  const row=screen.getByRole('checkbox',{name:'Select Learner A'}).closest('tr')!;
  expect(within(row).getByText('2.00')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'Preview summaries (1)'}));
  const dialog=await screen.findByRole('dialog');
  await within(dialog).findByText('0.00 / 5');
  expect(within(dialog).getByText('4.00 / 5')).toBeVisible();
  expect(within(dialog).getByText('Classroom cases at the current school')).toBeVisible();
  expect(within(dialog).getAllByText('2 attempts')).toHaveLength(2);
  expect(within(dialog).getAllByText('Room 210')).toHaveLength(2);
});
