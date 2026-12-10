import { handle } from '../../../vmi/core.mjs';
export const onRequest = ({request,env}) => handle(request,env);
