/** The authorized source stays on the temporary branch. Persist conclusions and
 * coverage, not a second copy of the database or the private screening scratchpad. */
export interface Sources {
  origin:string
  reference:string
  records:{ id:string; text:string }[]
}
type Row = Sources['records'][number]

export function batches(rows: Row[]) {
  const result: Row[][]=[]
  let size=0
  for (const row of rows) {
    if (!result.length || result.at(-1)!.length>=32 || size+row.text.length>55000) {
      result.push([])
      size=0
    }
    result.at(-1)!.push(row)
    size+=row.text.length
  }
  return result
}

export function requirePartition(batch: Row[], result: {picks:string[];hold:string[];pass:string[]}) {
  const remaining = new Set(batch.map(r=>r.id))
  if (remaining.size!==batch.length || ![...result.picks,...result.hold,...result.pass].every(id=>remaining.delete(id)) || remaining.size) {
    throw Error('Use every ID from this batch exactly once as a JSON string across picks, hold and pass.')
  }
}

function addresses(text:string) {
  return [...text.matchAll(/https?:\/\/[^\s"<>\x60\\\[\]]+/gi)].map(m=>{
    let raw=m[0].replace(/[.,;:!]+$/,'')
    while(raw.endsWith(')') && raw.split(')').length>raw.split('(').length) raw=raw.slice(0,-1)
    return raw
  })
}

export class Evidence {
  private readonly links=new Set<string>()
  readonly rows:Map<string, Row>
  readonly pages:Row[][]
  readonly sources?:Sources
  constructor(sources?:Sources) {
    this.sources=sources
    this.rows=new Map(sources?.records.map(row=>[row.id,row]))
    this.pages=batches(sources?.records??[])
    if (sources) {
      for (const text of [sources.reference,...sources.records.map(r=>r.text)]) {
        for (const raw of addresses(text)) {
          try {
            const url = new URL(raw)
            if (!url.username && !url.password) this.links.add(url.href)
          } catch { /* An incomplete or malformed URL is not a citable source. */ }
        }
      }
    }
  }

  checkLinks(markdown:string) {
    if (!this.sources) return
    for (const raw of addresses(markdown)) {
      const address=URL.parse(raw)
      if(!address || address.username || address.password || !this.links.has(address.href)) {
        throw Error('Use only exact original public links from the supplied records and references. Omit any invented or incomplete address.')
      }
    }
  }

  // Excerpts are always whole records. A specialist can retrieve any omitted record by ID.
  material(ids:string[],limit=48000) {
    const out:string[]=[]
    const omitted:string[]=[]
    for (const id of new Set(ids)) {
      const row=this.rows.get(id)
      if (!row) {omitted.push(id); continue}
      if (row.text.length>limit) {omitted.push(id);continue}
      out.push('record:'+id+' '+row.text)
      limit-=row.text.length
    }
    if (omitted.length) out.push('Not included here; request IDs individually if needed: '+omitted.join(', '))
    return out.join('\n')
  }

  linked(data:unknown,limit?:number) {
    const ids=[...JSON.stringify(data).matchAll(/record:([\w.-]+)/g)].map(m=>m[1].replace(/\.$/,''))
    return this.material(ids,limit)
  }

  quote(ref:string) {
    const row=this.rows.get(ref.replace(/^record:/,''))
    return ref.startsWith('record:') && row ? row.text.slice(0,350) : undefined
  }
}
