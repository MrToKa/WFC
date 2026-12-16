import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { request } from '@/api/http';
import { ProjectLocationReview } from './ProjectLocationReview';

vi.mock('@/api/http', () => ({ request: vi.fn() }));
const tag = '=H2=HA1=BTA2';
const proposal = { id:'one', tag,target:'=H2=UBA5',reason:'review',candidates:[],file:'Rack.pdf',page:17 };
const workspace = { modelVersionId:'current', jobs:[{id:'job',created_at:'2026-11-21T13:00:00Z',status:'review',estimated_usd:0.866,
  proposals:[proposal,{...proposal,id:'two',tag:'another'}],applied:{}}] };

function review(admin:boolean,writable:boolean) {
  render(<MemoryRouter><ProjectLocationReview projectId="aalborg" token="session" admin={admin} writable={writable}
    cables={[]} cableError={null} cablesLoading={false}/></MemoryRouter>);
}
describe('local project location review',()=>{
  it('opens the current project location from search even without a saved analysis', async () => {
    vi.mocked(request).mockResolvedValue({...workspace,jobs:[]});
    const cables = [
      { projectId: 'aalborg', fromLocation: tag, toLocation: 'Elsewhere', tag: 'Cable A' },
      { projectId: 'other', fromLocation: tag, tag: 'Cable B' },
    ] as import('@/api/types').Cable[];
    render(<MemoryRouter initialEntries={['/?tab=locator&location=' + encodeURIComponent(tag)]}>
      <ProjectLocationReview projectId="aalborg" token="session" admin={false} writable={false}
        cables={cables} cableError={null} cablesLoading={false}/>
    </MemoryRouter>);
    await screen.findByRole('link');
    expect(screen.getByText(tag).closest('details')).toHaveAttribute('open');
    expect(screen.getByText(/Cable A/)).toBeVisible();
    expect(screen.queryByText(/Cable B/)).toBeNull();
    expect(screen.queryByText('Elsewhere')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all locations' }));
    expect(screen.getByText('Elsewhere')).toBeVisible();
  });
  it('filters by object without authorizing a partial match and preserves source text', async()=>{
    const suggestion = {
      ...proposal, file:'План.pdf', evidence:'Оригинален цитат', candidates:['Pump 17'],
      localModel:{dbId:514,modelName:'Помпа',rackName:'R1',rackDbId:3},
    };
    vi.mocked(request).mockResolvedValue({...workspace,jobs:[{...workspace.jobs[0],proposals:[suggestion]}]});
    review(true,true);
    const field = await screen.findByRole('textbox',{name:'Location tag'});
    expect(screen.getByText(/Assigning a location affects all cables that share it/)).toBeInTheDocument();
    for (const value of ['помпа', '514', 'pump']) {
      fireEvent.change(field,{target:{value}});
      expect(screen.getByText('1 suggestion · 0 saved for this job')).toBeInTheDocument();
      expect(screen.getByRole('button',{name:'Check and assign unambiguous matches (0)'})).toBeDisabled();
      expect(screen.getByText('Enter an exact location tag to enable checking.')).toBeInTheDocument();
    }
    fireEvent.click(screen.getByText(/→ =H2=UBA5/));
    expect(screen.getByText('Оригинален цитат · План.pdf, p. 17')).toBeVisible();
    expect(screen.getByText('Помпа · ID 514 · Rack R1 · ID 3')).toBeVisible();
    fireEvent.change(field,{target:{value:'no match'}});
    expect(screen.getByText('No suggestions match this location or object.')).toBeInTheDocument();
    expect(screen.queryByText(tag)).toBeNull();
  });
  it('links to the current project when no analysis has suggestions', async()=>{
    vi.mocked(request).mockResolvedValue({...workspace,jobs:[]});
    review(true,true);
    expect(await screen.findByRole('link',{name:'Open project documents and analyses'}))
      .toHaveAttribute('href','/projects/aalborg?tab=locator&assistant=open#project-assistant');
    expect(screen.queryByRole('button',{name:/Check/})).toBeNull();
  });
  it('shows an English fallback when a request fails without a message', async()=>{
    vi.mocked(request).mockRejectedValue(null);
    review(true,true);
    expect(await screen.findByRole('alert')).toHaveTextContent('Verification failed.');
  });
  it('rechecks a single exact tag, then applies the selected saved analysis through the local endpoint',async()=>{
    vi.mocked(request).mockImplementation(async (path) => path.endsWith('/recheck')
      ? {checked:1,assigned:0,preserved:0,review:1,failed:0,proposals:[proposal]} : workspace);
    review(true,true);
    const field=await screen.findByRole('textbox',{name:'Location tag'});
    fireEvent.change(field,{target:{value:tag.slice(0,6)}});
    expect(screen.getByRole('button',{name:'Check locally (0)'})).toBeDisabled();
    fireEvent.change(field,{target:{value:tag}});
    fireEvent.click(screen.getByRole('button',{name:'Check locally (1)'}));
    await screen.findByRole('status');
    expect(request).toHaveBeenCalledWith('/api/projects/aalborg/assistant/jobs/job/recheck',
      {token:'session',method:'POST',body:{autoApply:false,tag}});
    await waitFor(()=>expect(field).toBeEnabled());
    fireEvent.change(field,{target:{value:''}});
    fireEvent.click(screen.getByRole('button',{name:'Check and assign unambiguous matches (2)'}));
    await waitFor(()=>expect(request).toHaveBeenCalledWith('/api/projects/aalborg/assistant/jobs/job/recheck',
      {token:'session',method:'POST',body:{autoApply:true}}));
    expect(vi.mocked(request).mock.calls.every(([path])=>!path.endsWith('/jobs'))).toBe(true);
  });
  it('allows read-only access to saved reasons without exposing mutations', async()=>{
    vi.mocked(request).mockResolvedValue(workspace);
    review(false,false);
    await screen.findByText(tag);
    expect(screen.queryByRole('button',{name:/Check/})).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
  it('shows the failed location tag with the returned error code',async()=>{
    vi.mocked(request).mockImplementation(async path => path.endsWith('/recheck')
      ? {checked:1,assigned:0,preserved:0,review:0,failed:1,errors:[{id:'one',code:'MODEL_CHANGED'}],proposals:[proposal]} : workspace);
    review(true,true);
    fireEvent.click(await screen.findByRole('button',{name:'Check and assign unambiguous matches (2)'}));
    expect(await screen.findByRole('list',{name:'Assignment errors'})).toHaveTextContent(tag + ' · MODEL_CHANGED');
    expect(screen.getByText(/Assignment error · MODEL_CHANGED/)).toBeInTheDocument();
  });
  it('shows the object change and sends replacement permission only on explicit apply',async()=>{
    const conflict={...proposal,existingModelObjectId:11,localModel:{dbId:22,modelName:'Transmitter',rackName:'UBA5',rackDbId:3}};
    const receipt={checked:1,assigned:0,replaced:0,preserved:1,review:0,failed:0,proposals:[conflict]};
    vi.mocked(request).mockImplementation(async (path, options) => {
      if (!path.endsWith('/recheck')) return workspace;
      return (options?.body as {autoApply?:boolean})?.autoApply
        ? {...receipt,assigned:1,preserved:0,replaced:1} : receipt;
    });
    review(true,true);
    const option=await screen.findByRole('checkbox',{name:/Replace the existing link/});
    expect(option).not.toBeChecked();
    const field=screen.getByRole('textbox',{name:'Location tag'});
    fireEvent.change(field,{target:{value:tag}});
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button',{name:'Check locally (1)'}));
    const endpoint='/api/projects/aalborg/assistant/jobs/job/recheck';
    await waitFor(()=>expect(request).toHaveBeenCalledWith(endpoint,{token:'session',method:'POST',body:{autoApply:false,tag}}));
    expect(await screen.findByText(/Previous object ID 11 → Proposed object ID 22/)).toBeInTheDocument();
    await waitFor(()=>expect(field).toBeEnabled());
    fireEvent.click(screen.getByRole('button',{name:'Check and assign unambiguous matches (1)'}));
    await waitFor(()=>expect(request).toHaveBeenCalledWith(endpoint,{token:'session',method:'POST',body:{autoApply:true,tag,replaceConflicting:true}}));
    await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('Newly assigned 0 · Replaced 1'));
    expect(option).not.toBeChecked();
  });
  it('hides replacement from a project editor without administrative access',async()=>{
    vi.mocked(request).mockResolvedValue(workspace);
    review(false,true);
    await screen.findByRole('button',{name:/Check locally/});
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button',{name:/assign/i})).toBeNull();
  });
  it('sends provider review only when selected and displays each decision',async()=>{
    const decisions=[
      {...proposal,providerDecision:{objectId:22,reason:'Инструментът съвпада с рака.'}},
      {...proposal,id:'two',tag:'another',providerDecision:{objectId:null,reason:'Има два кандидата.'}},
    ];
    vi.mocked(request).mockImplementation(async path => path.endsWith('/recheck')
      ? {checked:2,assigned:0,preserved:0,review:1,failed:0,requestUsage:{tokens:612,estimatedUsd:0.0033},proposals:decisions} : workspace);
    review(true,true);
    const option=await screen.findByRole('checkbox',{name:/to OpenAI/});
    expect(option).not.toBeChecked();
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button',{name:'Check with OpenAI (2)'}));
    const endpoint='/api/projects/aalborg/assistant/jobs/job/recheck';
    await waitFor(()=>expect(request).toHaveBeenCalledWith(endpoint,{token:'session',method:'POST',body:{autoApply:false,providerReview:true}}));
    expect(await screen.findByText('OpenAI selected object ID 22')).toBeInTheDocument();
    expect(screen.getByText('OpenAI left the location for review')).toBeInTheDocument();
    expect(screen.getByText(/Estimated total cost of the selected analysis.*0\.866 USD/)).toBeInTheDocument();
    expect(screen.getByText(/OpenAI usage for this check.*612 tokens.*0\.0033 USD/)).toBeInTheDocument();
    expect(screen.getByText(/Има два кандидата/)).toBeInTheDocument();
    const apply=screen.getByRole('button',{name:'Check with OpenAI and assign confirmed matches (2)'});
    await waitFor(()=>expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(()=>expect(request).toHaveBeenCalledWith(endpoint,{token:'session',method:'POST',body:{autoApply:true,providerReview:true}}));
    await waitFor(()=>expect(option).not.toBeChecked());
  });
});
