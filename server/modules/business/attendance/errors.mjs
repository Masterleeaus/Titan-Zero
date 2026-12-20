export class AttendanceError extends Error {
 constructor(status,message){super(message);this.status=status;}
}
export const conflict=()=>new AttendanceError(409,"Attendance changed. Refresh and reconcile before retrying.");
export const unavailable=()=>new AttendanceError(404,"Attendance record unavailable.");
export const denied=()=>new AttendanceError(403,"Current attendance permission required.");

