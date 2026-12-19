import { faceNames, requestedFace, faceSearch } from './faceUrl';
test.each(faceNames.map((name,index)=>[name,index]))('direct URL opens %s', (name,index)=>{
 expect(requestedFace('?face='+name)).toBe(index);
 expect(faceSearch('?token=abc&face=what',index)).toBe('?token=abc&face='+name);
});
test('closing a face removes only the face parameter',()=>{
 expect(faceSearch('?face=what&token=abc',null)).toBe('?token=abc');
 expect(requestedFace('?face=invalid')).toBe(-1);
 expect(requestedFace('')).toBe(-1);
});
