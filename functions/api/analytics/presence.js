import { forwardAnalytics } from "./_proxy.js";
export async function onRequestGet({ request }) { return forwardAnalytics(request, "/presence"); }
export async function onRequestPost({ request }) { return forwardAnalytics(request, "/presence"); }