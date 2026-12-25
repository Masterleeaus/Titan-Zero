const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** A specific unresolved source review is separate from publication or completion. */
export function hasExplicitSourceReviewHold(body:unknown):boolean {
  return record(body)&&record(body.publicationHold)&&body.publicationHold.held===true;
}

/** Retain identity and awareness, not actionable text or raw review reasons. */
export function heldLessonAwareness(body:unknown,lessonId:string) {
  const fields=record(body)?body:{};
  return {id:lessonId,title:typeof fields.title==='string'?fields.title:lessonId,moduleTitle:typeof fields.moduleTitle==='string'?fields.moduleTitle:null};
}
