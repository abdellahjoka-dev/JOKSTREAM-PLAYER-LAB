const ALLOWED_LOGO_HOSTS = new Set(["1000logos.net","104.36.20.225:5555","172.110.220.61","23.227.147.172","4.bp.blogspot.com","6.viki.io","729solutions.com","91.218.50.171","abstvradio.com","aimmgrowthfronts.com","alltimetrends.com","api.aws.telearabia.taprod.otv-se.com","api.nuget.org","artwork.api.espn.com","assets.fanart.tv","assets.football-logos.cc","autolobotomy.files.wordpress.com","azores-tv.s3-eu-west-1.amazonaws.com","bellmedia-images.imgix.net","blogger.googleusercontent.com","boutique.suisse.canalplus.com","canalcosta.cl","cdn-0.tvprofil.com","cdn-mnetcorporate.dstv.com","cdn.cheknews.ca","cdn.freebiesupply.com","cdn.iptvboss.pro","cdn.prod.website-files.com","cdn.ratingraph.com","cdn.ukairdates.com","cdn.watch.aetnd.com","cdn1.thecomeback.com","cineplay247.xyz","cloudfront-us-east-1.images.arcpublishing.com","cmero-ott-images-avod.ssl.cdn.cra.cz","cnta.bi","comedy.tv","cordcutting.com","cpb.org","d1.awsstatic.com","d1yjjnpx0p53s8.cloudfront.net","d24j9r7lck9cin.cloudfront.net","d35qfqdd1hb7yd.cloudfront.net","d3q28ziehdbm1a.cloudfront.net","d3tw7elnk2m6f4.cloudfront.net","digitalt.tv","downloadr2.apkmirror.com","dr56wvhu2c8zo.cloudfront.net","dvh1deh6tagwk.cloudfront.net","e3.365dm.com","encrypted-tbn0.gstatic.com","files-stage.digitalrussia.tv","geoiptv.me","github.com","hay.net","i.ibb.co","i.imgur.com","i.pinimg.com","i.ytimg.com","i0.wp.com","i2.wp.com","ic.c4assets.com","icon2.cleanpng.com","iconape.com","icons.tw:8080","iili.io","image-resizer-cloud-cdn.api.cms.amdvids.com","image.discovery.indazn.com","image.pbs.org","image.tmdb.org","image.winudf.com","image.xumo.com","images-0.rakuten.tv","images-na.ssl-images-amazon.com","images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com","images.amcselekt.es","images.crunchbase.com","images.ctfassets.net","images.fanart.tv","images.icon-icons.com","images.justwatch.com","images.marketpath.com","images.now-tv.com","images.samsung.com","images.squarespace-cdn.com","images.viaway.com","img-cdn.curl.pk:8880","img.kooora.com","img.new.livestream.com","img.redbull.com","img2.sport-tv-guide.live","imgo.rgcdn.nl","imgtr.ee","imgur.com","imgx.fubo.tv","indeltv.in","klax-tv.com","komonews.com","ky-tv.cc:25461","lh3.googleusercontent.com","lh6.googleusercontent.com","lionsgatechannels.com","lirp.cdn-website.com","live.megaflix.tv","live.realiptv.to:25461","logo.m3uassets.com","logo.mag-live.me","logos-world.net","lucaslagoons.com","m.media-amazon.com","main.realiptv.to:25461","master.webhop.net:25461","media-exp1.licdn.com","media.licdn.com","media.rtp.pt","media.telemundo33.com","media.telemundoutah.com","media.vod.vidgo.com","mixmedia.tv","next-episode.net","nohdralive.com","novelastvclubafrique.files.wordpress.com","occ-0-990-987.1.nflxso.net","offer.racingamerica.com","onlytimewilltell.xyz:2086","pbs.twimg.com","peru.mom-gmr.org","pickleballunion.com","pictures.grabien.com","pl.canalplus.com","play-lh.googleusercontent.com","prospeak.org","provider-static.plex.tv","purewows3.imgix.net","r-scale-4e.dcs.redcdn.pl","s.yimg.com","s3.i3ns.net","s3.i3ns.net:2052","s3.welocal.world","sc.dish.com","scripps.com","seeklogo.com","shiawaves.com","shopabctv.com","spellingbeeofcanada.ca","starz.imgix.net","starzplay-prod-ssl.akamaized.net","static.csport.tv","static.realiptv.to","static.skyassets.com","static.tab.co.nz","static.wikia.nocookie.net","static.wixstatic.com","static.www.nfl.com","supermedia.pl","swerve.tv","talksport.com","tegostream.com","themediaboxx.com","thumb.canalplus.pro","toonix.com","toppng.com","tse1.mm.bing.net","tse2.mm.bing.net","tse3.mm.bing.net","tse4.mm.bing.net","tvepg.eu","tvguide1.cbsistatic.com","tvseriesfinale.com","tvstar.live:8880","tvtvtv.ru","upload.wikimedia.org","variety.com","vignette.wikia.nocookie.net","vod-logo.mag-live.me","w7.pngwing.com","www.anglerchronicles.com","www.beinsports.com","www.bellmedia.ca","www.bravotv.com","www.creativefabrica.com","www.crtv.cm","www.eminem.net","www.failarmy.com","www.festivalawards.com","www.festivalfoodsturkeytrot.com","www.flosports.tv","www.freeview.co.uk","www.google.com","www.govictory.com","www.gstatic.com","www.hot.net.il","www.lancelot.tv","www.livenowfox.com","www.logo.wine","www.lyngsat.com","www.mix.hn","www.nhra.com","www.onetv.ca","www.pba.org","www.pngall.com","www.pngitem.com","www.pngkey.com","www.ranklogos.com","www.secsports.com","www.seminarsonly.com","www.sportspro.com","www.telenord.com","www.thesportsdb.com","www.tv2.no","www.uns.org.rs","www.vizionplus.tv","www.watchnextgentv.com","www.wdhn.com","xplatinmedia.com:8080","yt3.ggpht.com"]);

function isPublicHttpUrl(url) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (host.includes(':')) {
    const value = host.toLowerCase();
    if (value === '::1' || value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) return false;
    return false;
  }
  const parts = host.split('.');
  if (parts.length === 4 && parts.every(part => /^\d+$/.test(part))) {
    const [a,b,c,d] = parts.map(Number);
    if ([a,b,c,d].some(n => n < 0 || n > 255)) return false;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) return false;
    if (a === 203 && b === 0 && c === 113) return false;
  }
  return host.includes('.');
}

function hostKey(url) {
  return url.hostname.toLowerCase() + (url.port ? ':' + url.port : '');
}

export async function onRequestGet({ request }) {
  const incoming = new URL(request.url);
  const raw = String(incoming.searchParams.get('url') || '').trim();
  let target;
  try { target = new URL(raw); } catch {
    return Response.json({ error: 'invalid_logo_url' }, { status: 400 });
  }
  if (!ALLOWED_LOGO_HOSTS.has(hostKey(target)) || !isPublicHttpUrl(target)) {
    return Response.json({ error: 'logo_host_not_allowed' }, { status: 403 });
  }

  try {
    for (let hop = 0; hop < 4; hop += 1) {
      if (!isPublicHttpUrl(target)) {
        return Response.json({ error: 'logo_redirect_rejected' }, { status: 502 });
      }
      const response = await fetch(target.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' }
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return Response.json({ error: 'logo_redirect_invalid' }, { status: 502 });
        const next = new URL(location, target);
        if (!isPublicHttpUrl(next) || (next.port && !['80', '443'].includes(next.port))) {
          return Response.json({ error: 'logo_redirect_rejected' }, { status: 502 });
        }
        target = next;
        continue;
      }

      if (!response.ok) return Response.json({ error: 'logo_source_http_' + response.status }, { status: 502 });
      const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/')) {
        return Response.json({ error: 'logo_source_not_image' }, { status: 415 });
      }
      const headers = new Headers({
        'content-type': contentType,
        'cache-control': 'public, max-age=86400, s-maxage=604800',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': '*'
      });
      const length = Number(response.headers.get('content-length') || 0);
      if (length > 4 * 1024 * 1024) return Response.json({ error: 'logo_too_large' }, { status: 413 });
      if (length) headers.set('content-length', String(length));
      return new Response(response.body, { status: 200, headers });
    }
    return Response.json({ error: 'logo_too_many_redirects' }, { status: 502 });
  } catch (error) {
    return Response.json({ error: 'logo_proxy_failed', detail: String(error?.message || error).slice(0, 160) }, { status: 502 });
  }
}
