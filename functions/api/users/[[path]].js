import { handle } from '../../../staff/users.mjs';
export const onRequest = ({request,env}) => handle(request,env);
