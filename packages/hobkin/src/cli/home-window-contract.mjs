const shape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const text = value => typeof value === 'string' && value.length <= 4096;
const list = (value, check) => Array.isArray(value) && value.length <= 200 && value.every(check);
const action = value => value && typeof value === 'object' && text(value.label) && text(value.destination) && Object.keys(value).every(key=>['label','destination','ref','availability'].includes(key)) && (value.availability === undefined ? !Object.hasOwn(value,'ref') : ['offered','not-visible','human-only','unsupported'].includes(value.availability) && (value.availability==='offered' ? typeof value.ref==='string' && /^[\x21-\x7e]{1,256}$/.test(value.ref) : !Object.hasOwn(value,'ref')));
const entry = value => shape(value,['id','title','actions']) && text(value.id) && text(value.title) && list(value.actions, action);
const section = value => (shape(value,['id','kind','title','summary','status','entries']) || shape(value,['id','kind','title','summary','status','entries','reading']) && shape(value.reading,['asOf','lines']) && Number.isSafeInteger(value.reading.asOf) && value.reading.asOf>0 && list(value.reading.lines,text)) && ['available','empty','unavailable'].includes(value.status) && text(value.id) && text(value.kind) && text(value.title) && (value.summary === null || text(value.summary)) && list(value.entries,entry);
export function isHomeWindowView(value) {
  if (!shape(value,['screen','revision','visible','focus','overlay','selection','home']) || value.screen !== 'home' || value.visible !== true || value.overlay !== null || value.selection !== null || !(value.focus === null || text(value.focus)) || !Number.isSafeInteger(value.revision) || value.revision < 0) return false;
  const home = value.home;
  return shape(home,['source','selectedCard','asOf','status','sections']) && home.source === 'mounted-home' && (home.selectedCard === null || text(home.selectedCard)) && Number.isSafeInteger(home.asOf) && home.asOf > 0 && ['available','unavailable'].includes(home.status) && list(home.sections,section);
}

export function isHomeChoiceView(value) {
  if (!shape(value,['screen','revision','visible','focus','overlay','selection','homeChoice']) || value.visible!==true || ![null,'dialog'].includes(value.overlay) || value.selection!==null || !(value.focus===null||text(value.focus)) || !text(value.screen) || !Number.isSafeInteger(value.revision) || value.revision<0) return false;
  const choice=value.homeChoice;
  if (!shape(choice,['ref','destination','id']) || typeof choice.ref !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(choice.ref) || !text(choice.id) || !text(choice.destination)) return false;
  if (choice.destination==='external:human') return value.screen==='home' && value.overlay==='dialog';
  if (value.overlay!==null) return false;
  const [kind,...rest]=choice.destination.split(':');
  const target=rest.join(':');
  if (['local-select','local-dismiss','draft:unsent'].includes(choice.destination)) return value.screen==='home';
  if (kind==='local-prev'||kind==='local-next') return value.screen==='home' && text(target) && !!target;
  if (kind==='review') return value.screen==='review' && /^(?:change:[a-z0-9-]+:[A-Za-z0-9._-]+|pr:(?:[a-z0-9]+:)?[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/\d+)$/.test(target);
  if (kind==='screen') return value.screen===target;
  return ({report:'reports',routine:'routines',action:'actions',agent:'agent',project:'project',proof:'proof'})[kind]===value.screen && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(target);
}

export function isHomeGuideView(value) {
  if (!shape(value,['screen','revision','visible','focus','overlay','selection','homeGuide']) || value.visible!==true || value.selection!==null || !(value.focus===null||text(value.focus)) || !text(value.screen) || !Number.isSafeInteger(value.revision) || value.revision<0) return false;
  const g=value.homeGuide;
  if (!shape(g,['surface','status','id','title','at','stops','actions']) || !['tour','tip'].includes(g.surface) || !['available','unavailable','closed'].includes(g.status) || !(g.id===null||text(g.id)) || !(g.title===null||text(g.title)) || !list(g.actions,a=>['open','next','back','skip','done','close'].includes(a))) return false;
  if(g.surface==='tip')return value.overlay===null && g.at===null && g.stops===null && g.actions.every(a=>a==='close');
  return g.status==='available' ? value.screen==='home' && value.overlay==='tour' && Number.isSafeInteger(g.at)&&Number.isSafeInteger(g.stops)&&g.at>=0&&g.at<g.stops : value.overlay===null&&g.at===null&&g.stops===null;
}
