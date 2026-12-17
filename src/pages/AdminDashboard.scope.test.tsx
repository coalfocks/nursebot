import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import AdminDashboard from './AdminDashboard';

const context = vi.hoisted(() => ({
  from:vi.fn(), scope:null as string|null, role:'super_admin', school:'a' as string|null,
  called:[] as string[], limit:190, pause:false, mode:'',
}));
vi.mock('../lib/supabase', () => ({supabase:{from:context.from}}));
vi.mock('../stores/authStore', () => ({useAuthStore:()=>({
  user:{id:'actor'}, profile:{id:'actor',role:context.role,school_id:context.school}, activeSchoolId:context.scope,
})}));
vi.mock('../components/admin/AdminLayout',()=>({default:({children}:{children:ReactNode})=><>{children}</>}));
vi.mock('../components/admin/SchoolScopeSelector',()=>({default:()=>null}));
vi.mock('./StudentDashboard',()=>({default:()=>null}));
vi.mock('./TestRooms',()=>({default:()=>null}));

function rows(n:number,completed:number,feedback:number,school:string,role:string|null) {
  return Array.from({length:n},(_,i)=>({
    id:school+'-'+role+'-'+i, student_id:role+'-'+(i%10),school_id:school,
    student:role===null?null:{role}, is_sandbox:false, grade:null,
    status:i<completed?'completed':'assigned',feedback_status:i<feedback?'completed':'pending',
    mdm_score:role==='test_user'?5:4, communication_score:role==='test_user'?5:0,
  }));
}
const sample=[
  ...rows(958,949,947,'a','student'), ...rows(2796,2766,2757,'b','student'),
  ...rows(12,12,12,'b',null), ...rows(166,59,58,'b','test_user'),
  {...rows(1,1,1,'b','ignored')[0], is_sandbox:true},
  {...rows(1,1,1,'a','cancel')[0],status:'cancelled'},
];
beforeEach(()=>{
  Object.assign(context,{scope:null,role:'super_admin',school:'a',called:[],pause:false,mode:''});
  context.from.mockImplementation((table:string)=>{
    let records=sample;
    let head=false, first=0, last=999;
    const q={
      select:(_:string,opt?:{head?:boolean})=>{head=!!opt?.head;return q},
      eq:(key:keyof typeof sample[number],value:unknown)=>{
        records=records.filter(r=>r[key]===value);
        if(key==='school_id')context.called.push(String(value));
        return q;
      },
      neq:(key:keyof typeof sample[number],value:unknown)=>{records=records.filter(r=>r[key]!==value);return q},
      range:(start:number,end:number)=>{first=start;last=end;return q},
      order:()=>q,or:()=>q,in:()=>q,abortSignal:()=>q,
      then:(resolve:(v:unknown)=>void)=>{
        if(context.pause)return;
        if(table!=='student_room_assignments')return resolve({count:20,data:null,error:null});
        const page=records.slice(first,Math.min(last+1,first+context.limit));
        if(context.mode==='duplicate'&&first)page[0]=records[0];
        if(context.mode==='school')page[0]={...page[0],school_id:'wrong'};
        return resolve({count:records.length,data:head?null:page,error:null});
      },
    };
    return q;
  });
});
const view=()=><MemoryRouter><AdminDashboard /></MemoryRouter>;
it('matches classroom analytics across capped pages without test, sandbox or cancelled attempts',async()=>{
  render(view());
  expect(await screen.findByText('3727/3766 opportunities')).toBeVisible();
  expect(screen.getByText('3716/3727 completed')).toBeVisible();
  expect(screen.getByText('2')).toBeVisible();
  expect(screen.getByText('39')).toBeVisible();
  expect(screen.getByRole('link',{name:'Review outstanding feedback (11)'}))
    .toHaveAttribute('href','/admin/analytics?school=all&focus=waiting');
});
it('uses the signed-in school for administrators even with another selected school',async()=>{
  context.scope='b';context.role='school_admin';
  render(view());expect(await screen.findByText('949/958 opportunities')).toBeVisible();
  expect(screen.getByText('947/949 completed')).toBeVisible();
  expect(screen.getByRole('link',{name:'Review outstanding feedback (2)'}))
    .toHaveAttribute('href','/admin/analytics?focus=waiting');
  expect(new Set(context.called)).toEqual(new Set(['a']));
});
it('does not show the previous school while loading a new selection',async()=>{
  context.scope='a';const app=render(view());await screen.findByText('949/958 opportunities');
  context.pause=true;context.scope='b';app.rerender(view());
  expect(screen.queryByText('949/958 opportunities')).toBeNull();
  expect(screen.queryByText('9')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Loading');
});
it.each(['duplicate','school'])('refuses a %s mismatch and offers a fresh read',async mode=>{
  context.scope='a';context.mode=mode;render(view());
  await screen.findByRole('alert');expect(screen.queryByText('Cohort analytics')).toBeNull();
  context.mode='';fireEvent.click(screen.getByRole('button',{name:'Retry overview'}));
  expect(await screen.findByText('949/958 opportunities')).toBeVisible();
});
it('never loads a school administrator without a school',async()=>{
  context.role='school_admin';context.school=null;context.from.mockClear();render(view());
  expect(screen.getByRole('alert')).toBeVisible();expect(context.from).not.toHaveBeenCalled();
});

it('keeps the selected school in the review link and omits cancelled-only learners from participation', async () => {
  context.scope='a';
  render(view());
  const link = await screen.findByRole('link', { name: 'Review outstanding feedback (2)' });
  expect(link).toHaveAttribute('href','/admin/analytics?school=a&focus=waiting');
  expect(screen.getByText('10/10 learners')).toBeVisible();
});
