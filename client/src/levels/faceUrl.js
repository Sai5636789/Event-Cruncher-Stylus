export const faceNames = ['who', 'what', 'when', 'where', 'why', 'how'];
export function requestedFace(search) {
  return faceNames.indexOf(new URLSearchParams(search).get('face'));
}
export function faceSearch(search, index) {
  const params = new URLSearchParams(search);
  if (index === null) params.delete('face');
  else params.set('face', faceNames[index]);
  const query = params.toString();
  return query ? '?' + query : '';
}
