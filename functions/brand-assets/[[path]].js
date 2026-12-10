// The brand asset portal moved from /brand-assets/ to /brandassets/ (Dec 2026).
// Send old links, including shared ?asset= links, to the same page at the new address.
export const onRequest = ({ request }) => {
  const url = new URL(request.url);
  url.pathname = url.pathname.replace(/^\/brand-assets(?=\/|$)/, '/brandassets');
  if (url.pathname === '/brandassets') url.pathname = '/brandassets/';
  return Response.redirect(url.toString(), 301);
};
