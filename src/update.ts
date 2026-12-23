export type UpdatePhase = "idle"|"checking"|"noRelease"|"current"|"available"|"downloading"|"ready"|"cancelled"|"failed"|"installing";
export interface UpdateOffer { version:string; notes:string; publishedAt:string }
export interface UpdateStatus {
  currentVersion:string;
  enabled:boolean;
  reason:string|null;
  autoCheck:boolean;
  phase:UpdatePhase;
  offer:UpdateOffer|null;
  received:number;
  total:number|null;
  message:string|null;
  backupName:string|null;
  quickEntryBlocked:boolean;
}
export const updateBusy=(status:UpdateStatus|null)=>status?.phase==="checking"||status?.phase==="downloading"||status?.phase==="installing";
