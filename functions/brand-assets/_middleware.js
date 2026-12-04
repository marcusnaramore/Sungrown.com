import { gate } from '../../brand-assets/core.mjs';
export const onRequest = ({ request, env, next }) => gate(request, env, next);
