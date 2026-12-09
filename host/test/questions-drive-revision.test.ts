import { expect, test } from 'bun:test'
import { Questions } from '../src/questions.ts'

test('reusing a request ID cannot deliver an old answer or Later to a new asking', async () => {
  const questions = new Questions({onChange:()=>{},canShow:()=>true,typing:()=>false})
  const request = {requestId:'same',from:'fixture',question:'Which?',choices:[{value:'a',label:'A'},{value:'b',label:'B'}],other:true}
  const first = questions.ask(request)
  const before = questions.current()!
  questions.defer(before.id,before.revision)
  expect(await first).toBeNull()
  const second = questions.ask(request)
  const after = questions.current()!
  expect(after.revision).not.toBe(before.revision)
  expect(()=>questions.answer(before.id,{ value:'a' },before.revision)).toThrow()
  expect(()=>questions.defer(before.id,before.revision)).toThrow()
  expect(questions.current()).toEqual(after)
  questions.answer(after.id,{value:'b'},after.revision)
  expect(await second).toBe('b')
})
