import { forwardAnalytics } from "./_proxy.js";
export async function onRequestPost({ request }) { return forwardAnalytics(request, "/event"); }