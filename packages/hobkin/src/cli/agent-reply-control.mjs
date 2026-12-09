const labels = ['Yes, go ahead','No, let’s rethink','Open a Pull Request','Update Pull Request','Commit and push'];
export async function replyControl(ctx,words) {
  const [owner,flag,turnValue,label,...rest]=words;
  if(!/^durable:[a-f0-9]{8}$/.test(owner??'')||flag!=='--turn'||!(/^[1-9]\d{0,8}$/.test(turnValue??''))||!labels.includes(label)||rest.length>1||rest.length===1&&rest[0]!=='--json') throw Error('Use agents reply durable:ID --turn N OFFER [--json].');
  const turn=Number(turnValue),{ok,body}=await ctx.request('/agents/reply-offer',{owner,turn,label},'',180000);
  if(!ok&&body?.ok===false&&['invalid','forbidden','unauthorized','unavailable','unsupported','stale','busy','declined','indeterminate'].includes(body.code))throw Error(`Reply offer: ${body.code}.`);
  const run=`hobkin:${owner.slice(8)}:${turn+1}`;
  if(!ok||body?.ok!==true||body.home!==ctx.home||body.owner!==owner||body.turn!==turn||body.label!==label||body.run!==run||body.status!=='requested'||JSON.stringify(body).includes(ctx.token))throw Error('Invalid reply offer receipt.');
  return `${JSON.stringify({status:'requested',owner,turn,label,run},null,rest.length?0:2)}\n`;
}
