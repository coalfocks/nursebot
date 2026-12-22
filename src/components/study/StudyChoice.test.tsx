import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { StudyChoice } from './StudyChoice';
afterEach(cleanup);
const current = {revision:0, reviewed:false, enabled:false, version:'cu-2026-03-25'};
function setup(enabled=false) {
 const save=vi.fn(async (yes:boolean,_signature:string|null,revision:number)=>({...current,revision:revision+1,reviewed:true,enabled:yes}));
 const read=vi.fn(async()=>({...current,enabled,reviewed:enabled}));
 render(<StudyChoice account="a" read={read} save={save} documentUrl="/form.pdf" />);
 return {save,read};
}
it('offers the unmodified form, defaults off and lets a student decline without a signature',async()=>{
 const {save}=setup();
 expect((await screen.findByRole('link',{name:/Creighton/i})).getAttribute('href')).toBe('/form.pdf');
 expect(save).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:/Continue without/}));
 await screen.findByText('Feedback is off.');
 expect(save).toHaveBeenCalledWith(false,null,0);
});
it('requires a blank-by-default signature and separate choice before saving',async()=>{
 const {save}=setup();
 fireEvent.click(await screen.findByRole('button',{name:/Review and turn on/}));
 const field=screen.getByLabelText('Type your full name') as HTMLInputElement;
 expect(field.value).toBe('');
 const button=screen.getByRole('button',{name:'Sign and turn on'}) as HTMLButtonElement;
 fireEvent.change(field,{target:{value:'  '}});
 fireEvent.click(screen.getByRole('checkbox'));
 expect(button.disabled).toBe(true);
 fireEvent.change(field,{target:{value:'  Test Learner '}});
 fireEvent.click(button);
 await screen.findByText('Feedback is on.');
 expect(save).toHaveBeenCalledWith(true,'Test Learner',0);
 expect(screen.queryByDisplayValue('Test Learner')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Turn off feedback'}));
 await screen.findByText('Feedback is off.');
 expect(save).toHaveBeenLastCalledWith(false,null,1);
});
it('does not claim withdrawal if the request fails',async()=>{
 const {save}=setup(true);
 save.mockRejectedValueOnce(new Error('timeout'));
 fireEvent.click(await screen.findByRole('button',{name:'Turn off feedback'}));
 await screen.findByRole('alert');
 expect(screen.queryByText('Feedback is off.')).toBeNull();
});
it('does not reuse an earlier student’s choice on an account switch',async()=>{
 const save=vi.fn(), read=vi.fn().mockResolvedValueOnce({...current,enabled:true,reviewed:true}).mockRejectedValueOnce(Error());
 const common={save,read,documentUrl:'/form.pdf'};
 const r=render(<StudyChoice {...common} account="a"/>);
 await screen.findByRole('button',{name:'Turn off feedback'});
 r.rerender(<StudyChoice {...common} account="b"/>);
 await screen.findByRole('alert');
 expect(screen.queryByRole('button',{name:'Turn off feedback'})).toBeNull();
});it('fails closed for a different form version and clears signatures on cancel',async()=>{
 const save=vi.fn();
 const read=vi.fn().mockResolvedValueOnce({...current, version:'new'}).mockResolvedValueOnce(current);
 render(<StudyChoice account="a" read={read} save={save} documentUrl="/form.pdf" />);
 await screen.findByRole('alert');
 expect(screen.queryByRole('button',{name:/Review and turn on/})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Check again'}));
 fireEvent.click(await screen.findByRole('button',{name:/Review and turn on/}));
 fireEvent.change(screen.getByLabelText('Type your full name'),{target:{value:'Fictional Learner'}});
 fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
 expect(screen.queryByDisplayValue('Fictional Learner')).toBeNull();
 expect(save).not.toHaveBeenCalled();
});
