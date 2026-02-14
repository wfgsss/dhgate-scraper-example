const { Actor } = require('apify');
const { CheerioCrawler, ProxyConfiguration } = require('crawlee');

const BASE_URL = 'https://www.dhgate.com/wholesale/search.do';

/**
 * Extract products from DHgate search page HTML.
 * DHgate embeds JSON data in the last <script> tag (Next.js SSR).
 */
function extractProducts(html) {
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
    for (let i = scripts.length - 1; i >= 0; i--) {
        const content = scripts[i][1];
        if (content.startsWith('{"props":')) {
            try {
                const data = JSON.parse(content);
                return parsePageData(data);
            } catch (e) {
                continue;
            }
        }
    }
    return { products: [], totalCount: 0 };
}

function parsePageData(data) {
    const pageData = data?.props?.pageProps?.data || {};
    const rawProducts = pageData.totalProducts || [];
    const totalCount = parseInt(pageData.productCount || '0', 10);

    const products = rawProducts
        .filter(p => p.itemcode && p.productname)
        .map(p => ({
            itemcode: p.itemcode,
            productId: p.productid || '',
            productName: (p.productname || '').trim(),
            price: (p.price || '').trim(),
            simHighPrice: p.simHighPrice || '',
            minOrder: (p.minOrder || '').trim(),
            minOrderNum: p.minOrderNum || 0,
            currency: 'USD',
            productUrl: p.productDetailUrl || '',
            imageUrl: p.bigimagepath ? `https:${p.bigimagepath}` : '',
            seo300Image: p.seo300ImagePath ? `https:${p.seo300ImagePath}` : '',
            sellerName: p.domainname || '',
            sellerId: p.supplierid || '',
            sellerStoreUrl: p.sellerStoreUrl || '',
            sellerLevel: p.sellerTieringLevel || '',
            feedbackPercent: p.feedBackPercent || '',
            freeShipping: p.freeshipping === 1,
            isAd: p.isAd === 1,
            measure: p.measure || '',
            reviewCount: p.reviewCount || null,
            reviewScore: p.reviewsCore || null,
        }));

    return { products, totalCount };
}

Actor.main(async () => {
    const input = await Actor.getInput();
    const {
        searchKeywords = ['phone case'],
        maxPages = 3,
        sortType = '',
        shipCountry = 'us',
    } = input || {};

    const dataset = await Actor.openDataset();
    const proxyConfiguration = await Actor.createProxyConfiguration({
        groups: ['RESIDENTIAL'],
    }).catch(() => {
        console.log('Residential proxies not available, trying datacenter...');
        return Actor.createProxyConfiguration().catch(() => null);
    });

    // Build list of URLs to crawl
    const requests = [];
    for (const keyword of searchKeywords) {
        for (let page = 1; page <= maxPages; page++) {
            const params = new URLSearchParams({
                searchkey: keyword,
                pageNum: String(page),
            });
            if (sortType) params.set('sorttype', sortType);
            if (shipCountry) params.set('shipcountry', shipCountry);

            requests.push({
                url: `${BASE_URL}?${params.toString()}`,
                userData: { keyword, page },
            });
        }
    }

    let totalScraped = 0;

    const crawler = new CheerioCrawler({
        proxyConfiguration,
        maxConcurrency: 2,
        maxRequestRetries: 3,
        requestHandlerTimeoutSecs: 60,
        additionalMimeTypes: ['text/html'],
        preNavigationHooks: [
            (crawlingContext) => {
                crawlingContext.request.headers = {
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'en-US,en;q=0.9',
                    'Cache-Control': 'no-cache',
                };
            },
        ],
        async requestHandler({ request, body }) {
            const { keyword, page } = request.userData;
            const html = typeof body === 'string' ? body : body.toString();
            const { products, totalCount } = extractProducts(html);

            if (page === 1) {
                console.log(`Total results for "${keyword}": ${totalCount.toLocaleString()}`);
          }

            if (products.length === 0) {
                console.log(`Page ${page} for "${keyword}": no products found`);
                return;
            }

            const enriched = products.map(p => ({
                ...p,
                searchKeyword: keyword,
                pageNum: page,
            }));

            await dataset.pushData(enriched);
            totalScraped += products.length;
            console.log(`Page ${page} for "${keyword}": ${products.length} products (total: ${totalScraped})`);
        },

        async failedRequestHandler({ request }, error) {
            console.error(`Failed: ${request.url} - ${error.message}`);
        },
    });

    await crawler.run(requests);
    console.log(`\nDone! Total products scraped: ${totalScraped}`);
});
