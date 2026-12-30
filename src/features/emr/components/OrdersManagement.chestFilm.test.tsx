import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { OrdersManagement } from './OrdersManagement';
import type { Patient, MedicalOrder } from '../lib/types';
const { api, invoke } = vi.hoisted(() => ({ api: {
  listOrders: vi.fn(), getRoomContext: vi.fn(), addOrder: vi.fn(), listImagingStudies: vi.fn(),
  addImagingStudy: vi.fn(), updateImagingStudy: vi.fn(), listLabResults: vi.fn(), listClinicalNotes: vi.fn(), listVitals: vi.fn(),
}, invoke: vi.fn() }));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => ({ profile: {id:'u',role:'test_user'} }) }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke } } }));
vi.mock('./OrderEntry', () => ({ OrderEntry: ({onOrderPlaced}: {onOrderPlaced:(o:MedicalOrder)=>void}) =>
  <button onClick={() => onOrderPlaced({id:'o',patientId:'p',roomId:59,assignmentId:'a',category:'Imaging',orderName:'X-ray',instructions:'Portable AP chest radiograph after central line placement',priority:'STAT',status:'Active'} as MedicalOrder)}>Save chest request</button> }));
const patient = {id:'p',roomId:59,firstName:'Synthetic',lastName:'Case',allergies:[]} as Patient;
beforeEach(() => {
  vi.clearAllMocks();
  api.listOrders.mockResolvedValue([]); api.getRoomContext.mockResolvedValue({data:null,error:null});
  api.addOrder.mockImplementation(async o => o);
  api.listImagingStudies.mockResolvedValue([{id:'film',status:'Completed',report:'Saved source',orderName:'Portable AP chest — line position',assignmentId:null}]);
});
it('saves the chest order once and reuses the completed source without generating a pending duplicate', async () => {
  const updated=vi.fn();
  render(<MemoryRouter><OrdersManagement patient={patient} assignmentId="a" onImagingStudyUpdated={updated}
    orderAccess={{allowed:true,mode:'attempt',patientId:'p',roomId:59,assignmentId:'a'}} /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole('button',{name:/New Order/})).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button',{name:/New Order/}));
  await act(async () => fireEvent.click(screen.getByText('Save chest request')));
  await waitFor(() => expect(updated).toHaveBeenCalledTimes(1));
  expect(api.addOrder).toHaveBeenCalledTimes(1);
  expect(api.listImagingStudies).toHaveBeenCalledWith('p','a',59,true);
  expect(api.addImagingStudy).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps a saved order but refuses duplicate generation if source verification fails', async () => {
  api.listImagingStudies.mockRejectedValue(new Error('unavailable'));
  render(<MemoryRouter><OrdersManagement patient={patient} assignmentId="a"
    orderAccess={{allowed:true,mode:'attempt',patientId:'p',roomId:59,assignmentId:'a'}} /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole('button',{name:/New Order/})).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button',{name:/New Order/}));
  await act(async () => fireEvent.click(screen.getByText('Save chest request')));
  expect(await screen.findByText(/Imaging could not be verified/)).toBeInTheDocument();
  expect(api.addOrder).toHaveBeenCalledTimes(1);
  expect(api.addImagingStudy).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});
