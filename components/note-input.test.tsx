/**
 * Verifies identity-scoped sample loading and read-only financial previews.
 * Sample content comes from a mocked authenticated endpoint, not client names.
 * Preview controls must never invoke extraction or persist actual evidence.
 */
import { fireEvent,render,screen,waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach,expect,it,vi } from "vitest"
import { NoteInput } from "./note-input"
import { SESSION_EXPIRED_EVENT } from "@/lib/session-policy"
afterEach(()=>vi.unstubAllGlobals())
const period={id:"10000000-0000-4000-8000-000000000001",name:"Current period",startDate:"2026-01-01",endDate:"2026-12-31"}
function periodResponse(){return new Response(JSON.stringify({periods:[period]}))}
it("signals reauthentication when extraction gets a 401 response",async()=>{
  const request=vi.fn(async(input:string|URL|Request)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("/api/parse"))return Response.json({error:"Your session expired."},{status:401})
    return Response.json({projects:[]})
  })
  const expired=vi.fn()
  window.addEventListener(SESSION_EXPIRED_EVENT,expired,{once:true})
  try{
    vi.stubGlobal("fetch",request)
    render(<NoteInput initialMode="notes" onParsed={()=>{}}/>)
    await waitFor(()=>expect(screen.getByRole("combobox",{name:"Entry timesheet period"})).toHaveValue(period.id))
    fireEvent.change(screen.getByRole("textbox",{name:"Time worked notes"}),{target:{value:"Worked on a test project"}})
    await userEvent.click(screen.getByRole("button",{name:"Extract entries"}))
    await waitFor(()=>expect(expired).toHaveBeenCalledOnce())
    expect(screen.queryByRole("region",{name:"Extracted timesheet preview"})).not.toBeInTheDocument()
  }finally{window.removeEventListener(SESSION_EXPIRED_EVENT,expired)}
})
it("loads and extracts a synthetic Teams transcript scoped to the signed-in account",async()=>{
  const transcript="Synthetic Teams transcript: Own Person worked 2 hours on Sample Project."
  const request=vi.fn(async(input:string|URL|Request)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("teams-transcript"))return Response.json({notes:transcript,synthetic:true,transcript:true})
    if(url.includes("/api/parse"))return Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:2,project:"Sample Project",description:"Work"}]})
    return Response.json({projects:[{id:"p1",name:"Sample Project",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={()=>{}}/>)
  await userEvent.click(screen.getByRole("button",{name:"AI notes"}))
  await userEvent.click(screen.getByRole("button",{name:"Try sample transcript"}))
  expect(screen.getByRole("textbox",{name:"Time worked notes"})).toHaveValue(transcript)
  expect(screen.getByRole("button",{name:"Clear sample"})).toBeVisible()
  expect(screen.getByRole("textbox",{name:"Project for entry 1"})).toHaveValue("Sample Project")
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/api/samples?format=teams-transcript"),{cache:"no-store"})
})

it("sends a long transcript in complete bounded parts and combines all extracted rows",async()=>{
  const source="meeting notes ".repeat(1_500)
  const parsedRequests:Array<{notes:string;periodId:string}> = []
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("/api/parse")){
      parsedRequests.push(JSON.parse(String(init?.body)))
      const index=parsedRequests.length
      return Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:1,project:"Sample Project",description:`Work part ${index}`,evidenceQuote:`Work part ${index}`,reviewFlags:[]}]})
    }
    return Response.json({projects:[{id:"p1",name:"Sample Project",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={()=>{}}/>)
  await userEvent.click(screen.getByRole("button",{name:"AI notes"}))
  await waitFor(()=>expect(screen.getByRole("combobox",{name:"Entry timesheet period"})).toHaveValue(period.id))
  fireEvent.change(screen.getByRole("textbox",{name:"Time worked notes"}),{target:{value:source}})
  await userEvent.click(screen.getByRole("button",{name:"Extract entries"}))
  await waitFor(()=>expect(parsedRequests.length).toBeGreaterThan(1))
  await waitFor(()=>expect(screen.getByRole("textbox",{name:"Description for entry 2"})).toBeVisible())
  expect(parsedRequests.length).toBeGreaterThan(1)
  expect(parsedRequests.map(part=>part.notes).join("")).toBe(source)
  expect(screen.getByRole("textbox",{name:"Description for entry 1"})).toHaveValue("Work part 1")
})

it("automatically retries a timed-out transcript section as smaller parts",async()=>{
  const source="work sentence. ".repeat(390)
  const parsedRequests:Array<{notes:string;periodId:string}> = []
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("/api/parse")){
      parsedRequests.push(JSON.parse(String(init?.body)))
      if(parsedRequests.length===1)return Response.json({error:"This transcript section took too long."},{status:504})
      return Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:1,project:"Sample Project",description:`Recovered part ${parsedRequests.length-1}`,evidenceQuote:null,reviewFlags:[]}]})
    }
    return Response.json({projects:[{id:"p1",name:"Sample Project",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={()=>{}}/> )
  await userEvent.click(screen.getByRole("button",{name:"AI notes"}))
  await waitFor(()=>expect(screen.getByRole("combobox",{name:"Entry timesheet period"})).toHaveValue(period.id))
  fireEvent.change(screen.getByRole("textbox",{name:"Time worked notes"}),{target:{value:source}})
  await userEvent.click(screen.getByRole("button",{name:"Extract entries"}))
  await screen.findByRole("textbox",{name:"Description for entry 3"})
  expect(parsedRequests).toHaveLength(4)
  expect(parsedRequests.slice(1,3).map(part=>part.notes).join("")).toBe(parsedRequests[0].notes)
  expect(parsedRequests[1].notes.length).toBeLessThan(parsedRequests[0].notes.length)
})
it("retries a timed-out section shorter than 700 characters without losing text",async()=>{
  const source="Completed work details. ".repeat(28)
  const parsedRequests:string[]=[]
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("/api/parse")){
      parsedRequests.push(JSON.parse(String(init?.body)).notes)
      if(parsedRequests.length===1)return Response.json({error:"This transcript section timed out."},{status:504})
      return Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:1,project:"Sample Project",description:"Recovered work",evidenceQuote:null,reviewFlags:[]}]})
    }
    return Response.json({projects:[{id:"p1",name:"Sample Project",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={()=>{}}/>)
  await userEvent.click(screen.getByRole("button",{name:"AI notes"}))
  await waitFor(()=>expect(screen.getByRole("combobox",{name:"Entry timesheet period"})).toHaveValue(period.id))
  fireEvent.change(screen.getByRole("textbox",{name:"Time worked notes"}),{target:{value:source}})
  await userEvent.click(screen.getByRole("button",{name:"Extract entries"}))
  await screen.findByRole("textbox",{name:"Description for entry 2"})
  expect(parsedRequests).toHaveLength(3)
  expect(parsedRequests.slice(1).join("")).toBe(source)
})
it("does not expose extraction for account-manager sample preview",()=>{
  render(<NoteInput previewOnly onParsed={()=>{}}/>)
  expect(screen.queryByRole("button",{name:"Extract entries"})).not.toBeInTheDocument()
})
it("opens directly in AI notes mode when launched from the extraction shortcut",()=>{
  render(<NoteInput initialMode="notes" onParsed={()=>{}}/> )
  expect(screen.getByRole("button",{name:"AI notes"})).toHaveAttribute("aria-pressed","true")
  expect(screen.getByRole("button",{name:"Manual entry"})).toHaveAttribute("aria-pressed","false")
  expect(screen.getByRole("button",{name:"Try sample transcript"})).toBeVisible()
  expect(screen.getByRole("button",{name:"Extract entries"})).toBeVisible()
})
it("lets the patron review and save a Teams proposal as an ordinary draft",async()=>{
  const onParsed=vi.fn(async()=>{})
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.endsWith("/api/projects"))return Response.json({projects:[{id:"p1",name:"Field service",description:""}]})
    if(url.endsWith("/api/teams/transcripts/drafts"))return Response.json({drafts:[{id:"10000000-0000-4000-8000-000000000002",meetingDate:"2026-10-17",createdAt:"2026-10-18T10:00:00.000Z",entries:[{date:null,hours:2,project:"Field service",description:"Site inspection",evidence:[{cueId:1,start:"00:00:01.000",end:"00:00:04.000",text:"Worked on field service for two hours."}]}]}]})
    return Response.json({})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput initialMode="notes" onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(await screen.findByRole("button",{name:"Review proposal"}))
  expect(screen.getByRole("region",{name:"Extracted timesheet preview"})).toBeVisible()
  await user.click(screen.getByText(/Transcript evidence · 1 cue/))
  expect(await screen.findByText(/Worked on field service for two hours/)).toBeVisible()
  fireEvent.change(screen.getByLabelText("Work date for entry 1"),{target:{value:"2026-10-17"}})
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({date:"2026-10-17",project:"Field service",hours:2,description:"Site inspection"})],period.id,"10000000-0000-4000-8000-000000000002")
  expect(request).not.toHaveBeenCalledWith("/tanovo-time/api/teams/transcripts/drafts",expect.objectContaining({method:"PATCH",body:JSON.stringify({id:"10000000-0000-4000-8000-000000000002",status:"saved"})}))
})
it("shows background extraction failures and lets the patron retry their own job",async()=>{
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.endsWith("/api/projects"))return Response.json({projects:[]})
    if(url.endsWith("/api/teams/transcripts/drafts")&&init?.method==="PATCH")return Response.json({ok:true})
    return Response.json({drafts:[],extractionJobs:[{id:"10000000-0000-4000-8000-000000000003",meetingDate:"2026-10-16",status:"failed_final",attempts:5}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput initialMode="notes" onParsed={()=>{}}/>);const user=userEvent.setup()
  expect(await screen.findByText(/AI could not process the meeting from 2026-10-16 after 5 attempts/)).toBeVisible()
  await user.click(screen.getByRole("button",{name:"Retry"}))
  expect(request).toHaveBeenCalledWith("/tanovo-time/api/teams/transcripts/drafts",expect.objectContaining({method:"PATCH",body:JSON.stringify({id:"10000000-0000-4000-8000-000000000003",status:"retry"})}))
})
it("marks the fetched Teams transcript synthetic and lets users inspect its extraction",async()=>{
  const request=vi.fn(async(input:string|URL|Request)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("teams-transcript"))return Response.json({notes:"Synthetic Teams transcript: Own Person worked 2 hours on Sample Project.",synthetic:true,transcript:true})
    if(url.includes("/api/parse"))return Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:2,project:"Sample Project",description:"Work"}]})
    return Response.json({projects:[{id:"p1",name:"Sample Project",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={()=>{}}/>)
  await userEvent.click(screen.getByRole("button",{name:"AI notes"}))
  await userEvent.click(screen.getByRole("button",{name:"Try sample transcript"}))
  expect(screen.getByRole("textbox",{name:"Time worked notes"})).not.toHaveAttribute("readonly")
  expect(screen.getByText(/Demo transcript only/)).toBeInTheDocument()
  expect(screen.getByRole("region",{name:"Extracted timesheet preview"})).toBeVisible()
  await userEvent.click(screen.getByRole("button",{name:"Clear sample"}))
  expect(screen.getByRole("textbox",{name:"Time worked notes"})).not.toHaveAttribute("readonly")
})
it("requests the Teams sample transcript for the selected period",async()=>{
  const request=vi.fn(async(input:string|URL|Request)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("teams-transcript"))return Response.json({notes:"Synthetic transcript",synthetic:true,transcript:true})
    if(url.includes("/api/parse"))return Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:2,project:"Sample Project",description:"Work"}]})
    return Response.json({projects:[{id:"p1",name:"Sample Project",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={()=>{}}/>)
  await userEvent.click(screen.getByRole("button",{name:"AI notes"}))
  await userEvent.click(screen.getByRole("button",{name:"Try sample transcript"}))
  expect(request).toHaveBeenCalledWith(expect.stringContaining(`periodId=${period.id}`),{cache:"no-store"})
})
it("extracts the fetched Teams sample transcript immediately into the editable preview",async()=>{
  const periodId=period.id
  const transcript="Synthetic Microsoft Teams transcript.\n[00:02:14] Own Person: On 2026-10-17 I spent 2 hours on Field service completing an implementation task."
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("teams-transcript"))return Response.json({notes:transcript,synthetic:true,transcript:true})
    if(url.includes("/api/parse"))return Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:2,project:"Field service",description:"Implementation task",evidenceQuote:"spent 2 hours on Field service",reviewFlags:[]}]})
    return Response.json({projects:[{id:"p1",name:"Field service",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput initialMode="notes" onParsed={()=>{}}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"Try sample transcript"}))
  expect(request).toHaveBeenCalledWith(`/tanovo-time/api/samples?format=teams-transcript&periodId=${periodId}`,{cache:"no-store"})
  expect(request).toHaveBeenCalledWith("/tanovo-time/api/parse",expect.objectContaining({method:"POST",body:JSON.stringify({notes:transcript,periodId})}))
  expect(await screen.findByRole("region",{name:"Extracted timesheet preview"})).toHaveTextContent("Field service")
  expect(screen.getByRole("textbox",{name:"Time worked notes"})).toHaveValue(transcript)
})
it("does not pretend the sample was extracted when the configured AI provider fails",async()=>{
  const periodId=period.id
  const request=vi.fn(async(input:string|URL|Request)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.includes("teams-transcript"))return Response.json({notes:"Synthetic Teams transcript",synthetic:true,transcript:true})
    if(url.includes("/api/parse"))return Response.json({error:"AI extraction is connected, but this Vercel AI Gateway account does not currently have access to an inference provider. Enable Gateway credits or configure an approved provider key, then try again."},{status:503})
    return Response.json({projects:[{id:"p1",name:"Field service",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput initialMode="notes" onParsed={()=>{}}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"Try sample transcript"}))
  expect(await screen.findByRole("alert")).toHaveTextContent(/Enable Gateway credits/)
  expect(screen.queryByRole("region",{name:"Extracted timesheet preview"})).not.toBeInTheDocument()
  expect(screen.queryByRole("button",{name:"Save entries"})).not.toBeInTheDocument()
  expect(request).toHaveBeenCalledWith("/tanovo-time/api/parse",expect.objectContaining({body:JSON.stringify({notes:"Synthetic Teams transcript",periodId})}))
})
it("sends the selected configured period with AI extraction",async()=>{
  const onParsed=vi.fn(async()=>{})
  const request=vi.fn(async(input:string|URL|Request)=>String(input).includes("timesheet-periods")?periodResponse():String(input).includes("/api/projects")?Response.json({projects:[{id:"p1",name:"Project",description:""}]}):Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:2,project:"Project",description:"Work"}]}))
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}))
  await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"2 hours on Project")
  await user.click(screen.getByRole("button",{name:"Extract entries"}))
  expect(request).toHaveBeenCalledWith("/tanovo-time/api/parse",expect.objectContaining({method:"POST",body:JSON.stringify({notes:"2 hours on Project",periodId:period.id})}))
  expect(screen.getByRole("region",{name:"Extracted timesheet preview"})).toHaveTextContent("Project")
  expect(onParsed).not.toHaveBeenCalled()
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({date:"2026-10-17",project:"Project"})],period.id)
})
it("shows uncertainty flags and source grounding before a patron saves extracted entries",async()=>{
  const request=vi.fn(async(input:string|URL|Request)=>String(input).includes("timesheet-periods")?periodResponse():String(input).includes("/api/projects")?Response.json({projects:[]}):Response.json({entries:[{contractor:"Own Person",date:null,hours:null,project:"Unassigned",description:"Possible work",evidenceQuote:null,reviewFlags:["date_needs_confirmation","hours_needs_confirmation","project_needs_confirmation","evidence_unverified"]}]}))
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={()=>{}}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}));await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"We discussed a possible task.");await user.click(screen.getByRole("button",{name:"Extract entries"}))
  expect((await screen.findByText("Needs confirmation:")).parentElement).toHaveTextContent(/Confirm date.*Confirm hours.*Confirm project.*Check source evidence/)
  expect((screen.getByLabelText("Work date for entry 1") as HTMLInputElement).value).toMatch(/^2026-\d{2}-\d{2}$/)
  expect(screen.getByRole("spinbutton",{name:"Hours for entry 1"})).toHaveValue(8)
})
it("saves editable date and eight-hour defaults into the selected timesheet",async()=>{
  const onParsed=vi.fn(async()=>{})
  const request=vi.fn(async(input:string|URL|Request)=>String(input).includes("timesheet-periods")?periodResponse():String(input).includes("/api/projects")?Response.json({projects:[{id:"p1",name:"Field service",description:""}]}):Response.json({entries:[{contractor:"Own Person",date:null,hours:null,project:"Field service",description:"Site inspection",evidenceQuote:"Site inspection",reviewFlags:["date_needs_confirmation","hours_needs_confirmation"]}]}))
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}))
  await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"Site inspection")
  await user.click(screen.getByRole("button",{name:"Extract entries"}))
  const date=(await screen.findByLabelText("Work date for entry 1") as HTMLInputElement).value
  expect(date>=period.startDate&&date<=period.endDate).toBe(true)
  expect(screen.getByRole("spinbutton",{name:"Hours for entry 1"})).toHaveValue(8)
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({date,hours:8,project:"Field service"})],period.id)
})
it("fills an out-of-period note date so a patron can save and edit it later",async()=>{
  const onParsed=vi.fn(async()=>{})
  const request=vi.fn(async(input:string|URL|Request)=>String(input).includes("timesheet-periods")?periodResponse():String(input).includes("/api/projects")?Response.json({projects:[{id:"p1",name:"Field service",description:""}]}):Response.json({entries:[{contractor:"Own Person",date:"2027-01-04",hours:3,project:"Field service",description:"Site inspection",reviewFlags:["date_needs_confirmation"]}]}))
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}))
  await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"Site inspection on January 4")
  await user.click(screen.getByRole("button",{name:"Extract entries"}))
  const previewDate=(await screen.findByLabelText("Work date for entry 1") as HTMLInputElement).value
  expect(previewDate>=period.startDate&&previewDate<=period.endDate).toBe(true)
  expect(screen.getByText("Needs confirmation:").parentElement).toHaveTextContent("Note date 2027-01-04 was outside this period")
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({date:previewDate,hours:3})],period.id)
})
it("previews AI-discovered projects and creates them only after the user saves",async()=>{
  const onParsed=vi.fn(async()=>{})
  let projectReads=0
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.endsWith("/api/projects")&&init?.method==="POST")return Response.json({project:{id:"new-id",name:"New field project",description:""}},{status:201})
    if(url.includes("/api/parse"))return Response.json({entries:[{contractor:"Self",date:"2026-10-17",hours:2,project:"New field project",description:"Work"}]})
    projectReads++;return Response.json({projects:projectReads===1?[]:[{id:"new-id",name:"New field project",description:""}]})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput canCreateProjects onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}));await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"2 hours on New field project");await user.click(screen.getByRole("button",{name:"Extract entries"}))
  expect(screen.getByRole("region",{name:"Extracted timesheet preview"})).toBeVisible()
  expect(request).not.toHaveBeenCalledWith("/tanovo-time/api/projects",expect.objectContaining({method:"POST"}))
  await user.clear(screen.getByRole("textbox",{name:"Project for entry 1"}))
  await user.type(screen.getByRole("textbox",{name:"Project for entry 1"}),"Edited project")
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(request).toHaveBeenCalledWith("/tanovo-time/api/projects",expect.objectContaining({method:"POST",body:JSON.stringify({name:"Edited project"})}))
  expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({project:"Edited project"})],period.id)
})

it("derives a temporary project from the note and creates it when an allowlisted contractor saves",async()=>{
  const onParsed=vi.fn(async()=>{})
  let projectReads=0
  const projectName="Test: Inspected the Acme website"
  const request=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=String(input)
    if(url.includes("timesheet-periods"))return periodResponse()
    if(url.endsWith("/api/projects")&&init?.method==="POST")return Response.json({project:{id:"new-id",name:projectName,description:""}},{status:201})
    if(url.includes("/api/parse"))return Response.json({entries:[{contractor:"Self",date:null,hours:null,project:"Unassigned",description:"Inspected the Acme website.",evidenceQuote:"Inspected the Acme website.",reviewFlags:[]}]})
    projectReads++
    return Response.json({projects:projectReads===1?[]:[{id:"new-id",name:projectName,description:""}],timesheetTestMode:true})
  })
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}))
  await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"Inspected the Acme website")
  await user.click(screen.getByRole("button",{name:"Extract entries"}))
  expect(await screen.findByRole("textbox",{name:"Project for entry 1"})).toHaveValue(projectName)
  expect(screen.getByRole("spinbutton",{name:"Hours for entry 1"})).toHaveValue(8)
  expect(request).not.toHaveBeenCalledWith("/tanovo-time/api/projects",expect.objectContaining({method:"POST"}))
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  await waitFor(()=>expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({project:projectName,hours:8,date:expect.stringMatching(/^2026-\d{2}-\d{2}$/)})],period.id))
  expect(request).toHaveBeenCalledWith("/tanovo-time/api/projects",expect.objectContaining({method:"POST",body:JSON.stringify({name:projectName})}))
})
it("does not attempt project creation for unauthorized AI notes",async()=>{
  const onParsed=vi.fn(async()=>{})
  const request=vi.fn(async(input:string|URL|Request)=>String(input).includes("timesheet-periods")?periodResponse():String(input).includes("/api/projects")?Response.json({projects:[]}):Response.json({entries:[{contractor:"Self",date:"2026-10-17",hours:2,project:"New project",description:"Work"}]}))
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}));await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"2 hours on New project");await user.click(screen.getByRole("button",{name:"Extract entries"}))
  expect(onParsed).not.toHaveBeenCalled();expect(request).not.toHaveBeenCalledWith("/tanovo-time/api/projects",expect.objectContaining({method:"POST"}))
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(await screen.findByRole("alert")).toHaveTextContent(/Ask your manager to assign them/)
})
it("applies a selected project to every extracted row",async()=>{
  const onParsed=vi.fn(async()=>{})
  const request=vi.fn(async(input:string|URL|Request)=>String(input).includes("timesheet-periods")?periodResponse():String(input).includes("/api/projects")?Response.json({projects:[{id:"p1",name:"Assigned project",description:""}]}):Response.json({entries:[{contractor:"Own Person",date:"2026-10-17",hours:2,project:"Inferred project",description:"Work"}]}))
  vi.stubGlobal("fetch",request);render(<NoteInput onParsed={onParsed}/>);const user=userEvent.setup()
  await user.click(screen.getByRole("button",{name:"AI notes"}))
  await user.selectOptions(screen.getByLabelText("Project assignment for extracted entries"),"Assigned project")
  await user.type(screen.getByRole("textbox",{name:"Time worked notes"}),"2 hours on this work")
  await user.click(screen.getByRole("button",{name:"Extract entries"}))
  expect(screen.getByRole("textbox",{name:"Project for entry 1"})).toHaveValue("Assigned project")
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({project:"Assigned project"})],period.id)
})
it("creates a manual entry only after the user explicitly saves the queued row",async()=>{
  const onParsed=vi.fn(async()=>{})
  vi.stubGlobal("fetch",vi.fn(async(input:string|URL|Request)=>String(input).includes("timesheet-periods")?periodResponse():new Response(JSON.stringify({projects:[{id:"project-id",name:"Field operations",description:""}]}))))
  render(<NoteInput onParsed={onParsed}/>);const user=userEvent.setup()
  await user.selectOptions(await screen.findByLabelText("Assigned project"),"Field operations")
  await user.type(screen.getByLabelText("Hours"),"7.5")
  await user.type(screen.getByLabelText("Work description"),"Completed site inspection")
  await user.click(screen.getByRole("button",{name:"Add to timesheet"}))
  expect(onParsed).not.toHaveBeenCalled()
  expect(screen.getByText(/Field operations · 7.5h/)).toBeVisible()
  await user.click(screen.getByRole("button",{name:"Save entries"}))
  expect(onParsed).toHaveBeenCalledWith([expect.objectContaining({date:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),project:"Field operations",hours:7.5,description:"Completed site inspection"})],period.id)
})
