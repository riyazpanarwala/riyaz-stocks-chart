import axios from "axios";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MONTH_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export const ApiList = {
  ALL_INDICES: "/api/allIndices",
  MARKET_STATUS: "/api/marketStatus",
  MARKET_DATA_PRE_OPEN: "/api/market-data-pre-open?key=ALL",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDdMmYyyy(date) {
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  return `${day}-${month}-${year}`;
}

function getDateRangeChunks(startDate, endDate, chunkInDays = 66) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return [];
  }

  const ranges = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const finalEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate());

  while (cursor <= finalEnd) {
    const chunkEnd = new Date(cursor);
    chunkEnd.setDate(chunkEnd.getDate() + chunkInDays);
    const effectiveEnd = chunkEnd <= finalEnd ? chunkEnd : finalEnd;
    ranges.push({
      start: formatDdMmYyyy(cursor),
      end: formatDdMmYyyy(effectiveEnd),
    });
    cursor.setTime(effectiveEnd.getTime());
    cursor.setDate(cursor.getDate() + 1);
  }
  return ranges;
}

function num(value, fallback = 0) {
  return typeof value === "number" && !Number.isNaN(value) ? value : fallback;
}

function str(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function equityRefererSymbol(apiSymbol) {
  const s = apiSymbol.trim().toUpperCase();
  if (/^[A-Z0-9&-]+-EQ$/i.test(s)) {
    return s.replace(/-EQ$/i, "");
  }
  const match = /^(.*?)(EQ|BE|BL|BZ|IL|RL|W3|GB|GS|SM|ST)N$/i.exec(s);
  if (match && match[1].length > 0) {
    return match[1];
  }
  return s;
}

function isRetryableEndpointError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("401") ||
    message.includes("403") ||
    message.includes("404") ||
    message.includes("429") ||
    message.includes("500") ||
    message.includes("502") ||
    message.includes("503") ||
    message.includes("504")
  );
}

function parseSetCookies(jar, setCookieHeader) {
  if (!setCookieHeader) return;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    const pair = String(raw).split(";")[0];
    const eqIndex = pair.indexOf("=");
    if (eqIndex > 0) {
      const name = pair.slice(0, eqIndex).trim();
      const value = pair.slice(eqIndex + 1).trim();
      if (name) jar.set(name, value);
    }
  }
}

function serializeCookies(jar) {
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function isEquityDetailsShape(raw) {
  return Boolean(raw && typeof raw === "object" && raw.info && typeof raw.priceInfo === "object");
}

function isEquityTradeInfoShape(raw) {
  return Boolean(raw && typeof raw === "object" && raw.marketDeptOrderBook);
}

function isIntradayDataShape(raw) {
  return Boolean(raw && typeof raw === "object" && Array.isArray(raw.grapthData));
}

function normalizePreOpenMarket(detail) {
  const po = detail?.preOpenMarket ?? {};
  const atoRaw = po.ato ?? {};
  return {
    preopen: po.preopen ?? [],
    ato: {
      buy: atoRaw.buy ?? atoRaw.totalBuyQuantity ?? 0,
      sell: atoRaw.sell ?? atoRaw.totalSellQuantity ?? 0,
    },
    IEP: po.IEP ?? 0,
    totalTradedVolume: po.totalTradedVolume ?? 0,
    finalPrice: po.finalPrice ?? 0,
    finalQuantity: po.finalQuantity ?? 0,
    lastUpdateTime: po.lastUpdateTime ?? "",
    totalBuyQuantity: po.totalBuyQuantity ?? 0,
    totalSellQuantity: po.totalSellQuantity ?? 0,
    atoBuyQty: po.atoBuyQty ?? 0,
    atoSellQty: po.atoSellQty ?? 0,
  };
}

function mapPreOpenRowToEquityDetails(row, symbol, currentMarketType = "preOpen") {
  const meta = row?.metadata ?? {};
  const upper = symbol.toUpperCase();
  const series = str(meta.series, "EQ");
  const lastPrice = num(meta.lastPrice, num(row?.priceInfo?.lastPrice));
  const change = num(meta.change, num(row?.priceInfo?.change));
  const pChange = num(meta.pChange, num(row?.priceInfo?.pChange));
  const previousClose = num(meta.previousClose, num(row?.priceInfo?.prevClose, lastPrice));
  const yearHigh = num(meta.yearHigh, lastPrice);
  const yearLow = num(meta.yearLow, lastPrice);

  return {
    info: {
      symbol: upper,
      companyName: str(meta.companyName, upper),
      industry: str(meta.industry),
      activeSeries: [series],
      debtSeries: [],
      tempSuspendedSeries: [],
      isFNOSec: false,
      isCASec: false,
      isSLBSec: false,
      isDebtSec: false,
      isSuspended: false,
      isETFSec: false,
      isDelisted: false,
      isin: str(meta.isinCode),
      slb_isin: "",
      listingDate: str(meta.listingDate),
      isMunicipalBond: false,
      isHybridSymbol: false,
      segment: "CM",
      isTop10: false,
      identifier: str(meta.identifier, `${upper}${series}`),
    },
    metadata: {
      series,
      symbol: upper,
      isin: str(meta.isinCode),
      status: str(meta.status, "Active"),
      listingDate: str(meta.listingDate),
      industry: str(meta.industry),
      lastUpdateTime: str(meta.lastUpdateTime),
      pdSectorPe: 0,
      pdSymbolPe: 0,
      pdSectorInd: "",
      pdSectorIndAll: [],
    },
    securityInfo: {
      boardStatus: "Active",
      tradingStatus: "Active",
      tradingSegment: "CM",
      sessionNo: "",
      slb: "No",
      classOfShare: "Equity",
      derivatives: "Yes",
      surveillance: { surv: null, desc: null },
      faceValue: 0,
      issuedSize: 0,
    },
    sddDetails: { SDDAuditor: "", SDDStatus: "" },
    currentMarketType,
    priceInfo: {
      lastPrice,
      change,
      pChange,
      previousClose,
      open: row?.priceInfo?.open ?? lastPrice,
      close: row?.priceInfo?.close ?? lastPrice,
      vwap: lastPrice,
      stockIndClosePrice: 0,
      lowerCP: "",
      upperCP: "",
      pPriceBand: "",
      basePrice: previousClose,
      intraDayHighLow: { min: yearLow, max: yearHigh, value: lastPrice },
      weekHighLow: { min: yearLow, minDate: "", max: yearHigh, maxDate: "", value: lastPrice },
      iNavValue: null,
      checkINAV: false,
      tickSize: 0.05,
      ieq: "",
    },
    industryInfo: {
      macro: "",
      sector: "",
      industry: str(meta.industry),
      basicIndustry: str(meta.industry),
    },
    preOpenMarket: normalizePreOpenMarket(row?.detail),
  };
}

function mapPreOpenRowToEquityTradeInfo(row) {
  const meta = row?.metadata ?? {};
  const po = normalizePreOpenMarket(row?.detail);
  const series = str(meta.series, "EQ");
  const bid = po.preopen
    .filter((level) => level.buyQty > 0)
    .map((level) => ({ price: level.price, quantity: level.buyQty }));
  const ask = po.preopen
    .filter((level) => level.sellQty > 0)
    .map((level) => ({ price: level.price, quantity: level.sellQty }));
  const totalTradedVolume = num(po.totalTradedVolume, num(meta.finalQuantity));
  const totalTurnover = num(meta.totalTurnover);
  const totalTradedValue = totalTurnover > 0 ? totalTurnover / 100000 : 0;
  const totalMarketCap = typeof meta.marketCap === "number" ? meta.marketCap : num(meta.marketCap, 0);
  const open = num(po.finalPrice, num(meta.iep, num(meta.lastPrice)));

  return {
    noBlockDeals: true,
    bulkBlockDeals: [],
    marketDeptOrderBook: {
      totalBuyQuantity: po.totalBuyQuantity,
      totalSellQuantity: po.totalSellQuantity,
      open,
      bid,
      ask,
      tradeInfo: {
        totalTradedVolume,
        totalTradedValue,
        totalMarketCap,
        ffmc: 0,
        impactCost: 0,
        cmDailyVolatility: "",
        cmAnnualVolatility: "",
        marketLot: "",
        activeSeries: series,
      },
      valueAtRisk: {
        securityVar: 0,
        indexVar: 0,
        varMargin: 0,
        extremeLossMargin: 0,
        adhocMargin: 0,
        applicableMargin: 0,
      },
    },
    securityWiseDP: {
      quantityTraded: totalTradedVolume,
      deliveryQuantity: 0,
      deliveryToTradedQuantity: 0,
      seriesRemarks: null,
      secWiseDelPosDate: po.lastUpdateTime || "",
    },
  };
}

function mapChartingToIntradayData(chart, symbol) {
  const upper = symbol.toUpperCase();
  const points = chart?.data ?? [];
  return {
    identifier: `${upper}EQN`,
    name: upper,
    grapthData: points.map((point) => [point.time, point.close, "NM"]),
    closePrice: points.length ? points[points.length - 1].close : 0,
  };
}

function pickNearestExpiry(expiryDates) {
  if (!Array.isArray(expiryDates) || expiryDates.length === 0) {
    const today = new Date();
    const day = String(today.getDate()).padStart(2, "0");
    return `${day}-${MONTH_NAMES[today.getMonth()]}-${today.getFullYear()}`;
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let nearestExpiry = null;
  let nearestDate = null;

  for (const strDate of expiryDates) {
    const parts = String(strDate).split("-");
    if (parts.length !== 3) continue;
    const day = parseInt(parts[0], 10);
    const month = MONTH_NAMES.indexOf(parts[1]);
    const year = parseInt(parts[2], 10);
    if (month === -1 || Number.isNaN(day) || Number.isNaN(year)) continue;
    const date = new Date(year, month, day);
    date.setHours(0, 0, 0, 0);
    if (date >= today && (!nearestDate || date < nearestDate)) {
      nearestDate = date;
      nearestExpiry = strDate;
    }
  }

  return nearestExpiry ?? expiryDates[expiryDates.length - 1];
}

export class NseIndia {
  constructor() {
    this.baseUrl = "https://www.nseindia.in";
    this.chartingBaseUrl = "https://charting.nseindia.com";
    this.cookieMaxAge = 60;
    this.maxRetries = 3;
    this.noOfConnections = 0;

    this.nseJar = new Map();
    this.nseCookieExpiry = 0;
    this.nseCookieUsedCount = 0;

    this.chartingJar = new Map();
    this.chartingCookieExpiry = 0;
    this.chartingCookieUsedCount = 0;

    this.preOpenCache = null;

    this.http = axios.create({ timeout: 20000 });
    this.apiHeaders = {
      Referer: "https://www.nseindia.in/",
      Accept: "application/json, text/plain, */*",
      Origin: "https://www.nseindia.in",
      "Accept-Language": "en-US,en;q=0.9",
      "Accept-Encoding": "gzip, deflate, br",
      Connection: "keep-alive",
      "User-Agent": DEFAULT_USER_AGENT,
    };
  }

  invalidateNseSession() {
    this.nseJar.clear();
    this.nseCookieExpiry = 0;
    this.nseCookieUsedCount = 0;
  }

  isAuthError(error) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      return status === 401 || status === 403;
    }
    return false;
  }

  toHttpError(error) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status ?? "unknown";
      const url = error.config?.url ?? "unknown URL";
      return new Error(`Request failed with status code ${status} (${url})`);
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  async ensureNseSession(force = false) {
    const needsRefresh =
      force ||
      this.nseJar.size === 0 ||
      this.nseCookieUsedCount > 10 ||
      this.nseCookieExpiry <= Date.now();

    if (needsRefresh) {
      this.nseJar.clear();
      const res = await this.http.get(`${this.baseUrl}/`, {
        headers: {
          "User-Agent": DEFAULT_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "gzip, deflate, br",
          "Sec-Fetch-Dest": "document",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Site": "none",
          "Sec-Fetch-User": "?1",
          "Upgrade-Insecure-Requests": "1",
          Connection: "keep-alive",
        },
      });
      parseSetCookies(this.nseJar, res.headers?.["set-cookie"]);
      this.nseCookieUsedCount = 0;
      this.nseCookieExpiry = Date.now() + this.cookieMaxAge * 1000;
    }
    this.nseCookieUsedCount++;
    return serializeCookies(this.nseJar);
  }

  async ensureChartingSession(force = false) {
    const needsRefresh =
      force ||
      this.chartingJar.size === 0 ||
      this.chartingCookieUsedCount > 10 ||
      this.chartingCookieExpiry <= Date.now();

    if (needsRefresh) {
      this.chartingJar.clear();
      const res = await this.http.get(`${this.chartingBaseUrl}/`, {
        headers: {
          Referer: `${this.chartingBaseUrl}/`,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "gzip, deflate, br",
          Connection: "keep-alive",
          "User-Agent": DEFAULT_USER_AGENT,
        },
      });
      parseSetCookies(this.chartingJar, res.headers?.["set-cookie"]);
      this.chartingCookieUsedCount = 0;
      this.chartingCookieExpiry = Date.now() + this.cookieMaxAge * 1000;
    }
    this.chartingCookieUsedCount++;
    return serializeCookies(this.chartingJar);
  }

  async warmNsePage(path, referer = `${this.baseUrl}/`) {
    try {
      const cookie = serializeCookies(this.nseJar);
      const res = await this.http.get(`${this.baseUrl}${path}`, {
        headers: {
          "User-Agent": DEFAULT_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "gzip, deflate, br",
          "Sec-Fetch-Dest": "document",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Site": "same-origin",
          Connection: "keep-alive",
          Referer: referer,
          ...(cookie ? { Cookie: cookie } : {}),
        },
      });
      parseSetCookies(this.nseJar, res.headers?.["set-cookie"]);
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (status === 403 || status === 502 || status === 503) return;
      }
      throw this.toHttpError(error);
    }
  }

  async getData(url, domain = "nse") {
    let retries = 0;
    let sessionRefreshed = false;

    while (retries < this.maxRetries) {
      while (this.noOfConnections >= 5) {
        await sleep(500);
      }
      this.noOfConnections++;

      try {
        if (domain === "charting") {
          const chartingHeaders = {
            Referer: `${this.chartingBaseUrl}/`,
            Accept: "application/json, text/plain, */*",
            "Accept-Language": "en-GB,en;q=0.5",
            "Accept-Encoding": "gzip, deflate, br",
            Connection: "keep-alive",
            "User-Agent": DEFAULT_USER_AGENT,
          };
          const nseCookie = await this.ensureNseSession(sessionRefreshed);
          let response;
          try {
            response = await this.http.get(url, {
              headers: { ...chartingHeaders, ...(nseCookie ? { Cookie: nseCookie } : {}) },
            });
          } catch (primaryError) {
            const chartingCookie = await this.ensureChartingSession(this.isAuthError(primaryError));
            response = await this.http.get(url, {
              headers: { ...chartingHeaders, ...(chartingCookie ? { Cookie: chartingCookie } : {}) },
            });
          }
          return response.data;
        }

        await this.ensureNseSession(sessionRefreshed);
        const headers = { ...this.apiHeaders };

        if (url.includes("/api/quote-equity") || url.includes("/api/NextApi/apiClient/GetQuoteApi")) {
          const match = url.match(/[?&]symbol=([^&]+)/);
          const apiSymbol = match ? decodeURIComponent(match[1]) : "TCS";
          const refSymbol = equityRefererSymbol(apiSymbol);
          await this.warmNsePage(`/get-quotes/equity?symbol=${encodeURIComponent(refSymbol)}`);
          headers.Referer = `${this.baseUrl}/get-quotes/equity?symbol=${encodeURIComponent(refSymbol)}`;
        } else if (url.includes("/api/equity-stockIndices")) {
          const match = url.match(/[?&]index=([^&]+)/);
          const index = match ? decodeURIComponent(match[1]) : "NIFTY%2050";
          const indexPath = `/market-data/live-equity-market?symbol=${encodeURIComponent(index)}`;
          await this.warmNsePage(indexPath);
          headers.Referer = `${this.baseUrl}${indexPath}`;
        }

        const cookie = serializeCookies(this.nseJar);
        if (cookie) headers.Cookie = cookie;

        const response = await this.http.get(url, { headers });
        parseSetCookies(this.nseJar, response.headers?.["set-cookie"]);
        return response.data;
      } catch (error) {
        retries++;
        if (this.isAuthError(error) && !sessionRefreshed) {
          this.invalidateNseSession();
          sessionRefreshed = true;
          continue;
        }
        throw this.toHttpError(error);
      } finally {
        this.noOfConnections--;
      }
    }

    throw new Error(`NSE request failed after ${this.maxRetries} attempts`);
  }

  getDataByEndpoint(apiEndpoint) {
    return this.getData(`${this.baseUrl}${apiEndpoint}`);
  }

  getAllIndices() {
    return this.getDataByEndpoint(ApiList.ALL_INDICES);
  }

  getMarketStatus() {
    return this.getDataByEndpoint(ApiList.MARKET_STATUS);
  }

  getPreOpenMarketData() {
    return this.getDataByEndpoint(ApiList.MARKET_DATA_PRE_OPEN);
  }

  async getPreOpenMarketCached() {
    if (!this.preOpenCache || this.preOpenCache.expiry <= Date.now()) {
      const data = await this.getPreOpenMarketData();
      this.preOpenCache = { data, expiry: Date.now() + this.cookieMaxAge * 1000 };
    }
    return this.preOpenCache.data;
  }

  async getEquityStockIndices(index) {
    const indexParam = encodeURIComponent(index.toUpperCase());
    const normalize = (raw) => ({ ...raw, data: raw?.data ?? raw?.records ?? [] });

    try {
      const legacy = await this.getData(`${this.baseUrl}/api/equity-stockIndices?index=${indexParam}`);
      const normalized = normalize(legacy);
      if (normalized.data?.length) return normalized;
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (!message.includes("404")) throw err;
    }

    const summary = await this.getData(`${this.baseUrl}/api/equity-stockIndex?index=${indexParam}`);
    return normalize(summary);
  }

  async getEquityDetails(symbol) {
    const upper = symbol.toUpperCase();
    const attempts = [];

    try {
      const raw = await this.getDataByEndpoint(`/api/quote-equity?symbol=${encodeURIComponent(upper)}`);
      if (isEquityDetailsShape(raw)) return raw;
      attempts.push("quote-equity: unexpected response shape");
    } catch (error) {
      attempts.push(`quote-equity: ${error instanceof Error ? error.message : String(error)}`);
      if (!isRetryableEndpointError(error)) throw error;
    }

    try {
      const preOpen = await this.getPreOpenMarketCached();
      const row = preOpen?.data?.find((entry) => entry?.metadata?.symbol === upper);
      if (row) return mapPreOpenRowToEquityDetails(row, upper);
      attempts.push("pre-open: symbol not found");
    } catch (error) {
      attempts.push(`pre-open: ${error instanceof Error ? error.message : String(error)}`);
    }

    throw new Error(`No equity quote available for ${upper}. Attempts: ${attempts.join("; ")}`);
  }

  async getEquityTradeInfo(symbol) {
    const upper = symbol.toUpperCase();
    const attempts = [];

    try {
      const raw = await this.getDataByEndpoint(
        `/api/quote-equity?symbol=${encodeURIComponent(upper)}&section=trade_info`
      );
      if (isEquityTradeInfoShape(raw)) return raw;
      attempts.push("quote-equity trade_info: unexpected response shape");
    } catch (error) {
      attempts.push(`quote-equity trade_info: ${error instanceof Error ? error.message : String(error)}`);
      if (!isRetryableEndpointError(error)) throw error;
    }

    try {
      const preOpen = await this.getPreOpenMarketCached();
      const row = preOpen?.data?.find((entry) => entry?.metadata?.symbol === upper);
      if (row) return mapPreOpenRowToEquityTradeInfo(row, upper);
      attempts.push("pre-open: symbol not found");
    } catch (error) {
      attempts.push(`pre-open: ${error instanceof Error ? error.message : String(error)}`);
    }

    throw new Error(`No equity trade info available for ${upper}. Attempts: ${attempts.join("; ")}`);
  }

  getEquityCorporateInfo(symbol) {
    return this.getDataByEndpoint(
      `/api/top-corp-info?symbol=${encodeURIComponent(symbol.toUpperCase())}&market=equities`
    );
  }

  async getEquitySymbolInfo(symbol, segment = "") {
    const url =
      `${this.chartingBaseUrl}/v1/exchanges/symbolsDynamic` +
      `?symbol=${encodeURIComponent(symbol)}&segment=${encodeURIComponent(segment)}`;
    const response = await this.getData(url, "charting");
    const list = Array.isArray(response)
      ? response
      : Array.isArray(response?.data)
        ? response.data
        : [];
    if (list.length === 0) throw new Error(`No symbol info found for: ${symbol}`);
    const upper = symbol.toUpperCase();
    return list.find((s) => s?.symbol?.toUpperCase() === upper) ?? list[0];
  }

  async getEquityChartHistoricalData(
    symbol,
    range,
    token,
    symbolType = "Equity",
    chartType = "I",
    timeInterval = "5"
  ) {
    const endDate = range?.end ?? new Date();
    const startDate = range?.start ?? new Date(endDate.getTime() - 24 * 60 * 60 * 1000);
    const fromDate = Math.floor(startDate.getTime() / 1000);
    const toDate = Math.floor(endDate.getTime() / 1000);

    let resolvedToken = token;
    if (!resolvedToken) {
      const symbolInfo = await this.getEquitySymbolInfo(symbol);
      resolvedToken = symbolInfo.scripcode;
    }

    const url =
      `${this.chartingBaseUrl}/v1/charts/symbolHistoricalData?` +
      `fromDate=${fromDate}&toDate=${toDate}` +
      `&symbol=${encodeURIComponent(symbol)}` +
      `&token=${resolvedToken}` +
      `&symbolType=${encodeURIComponent(symbolType)}` +
      `&chartType=${encodeURIComponent(chartType)}` +
      `&timeInterval=${timeInterval}`;
    return this.getData(url, "charting");
  }

  async getEquityIntradayData(symbol) {
    const upper = symbol.toUpperCase();
    const attempts = [];

    for (const chartSymbol of [`${upper}-EQ`, upper]) {
      try {
        const raw = await this.getDataByEndpoint(
          `/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolChartData` +
            `&symbol=${encodeURIComponent(chartSymbol)}&days=1D`
        );
        if (isIntradayDataShape(raw)) {
          return { ...raw, name: raw.name || upper };
        }
        attempts.push(`${chartSymbol}: unexpected response shape`);
      } catch (error) {
        attempts.push(`${chartSymbol}: ${error instanceof Error ? error.message : String(error)}`);
        if (!isRetryableEndpointError(error)) throw error;
      }
    }

    try {
      const chart = await this.getEquityChartHistoricalData(upper, undefined, undefined, "Equity", "I", "5");
      if (chart?.data?.length) return mapChartingToIntradayData(chart, upper);
      attempts.push("charting: empty data");
    } catch (error) {
      attempts.push(`charting: ${error instanceof Error ? error.message : String(error)}`);
    }

    throw new Error(`No intraday data available for ${upper}. Attempts: ${attempts.join("; ")}`);
  }

  async getEquitySeries(symbol) {
    const response = await this.getDataByEndpoint(
      `/api/NextApi/apiClient/GetQuoteApi?functionName=histTradeDataSeries` +
        `&symbol=${encodeURIComponent(symbol.toUpperCase())}`
    );
    return { data: Array.isArray(response) ? response : [] };
  }

  async getEquityHistoricalData(symbol, range) {
    const upper = symbol.toUpperCase();
    let activeSeries = "EQ";

    if (!range) {
      const data = await this.getEquityDetails(upper);
      activeSeries = data.info?.activeSeries?.length ? data.info.activeSeries[0] : "EQ";
      const now = new Date();
      const listingDate = new Date(data.metadata?.listingDate);
      const fallbackStart = new Date(now);
      fallbackStart.setFullYear(now.getFullYear() - 1);
      range = {
        start: Number.isNaN(listingDate.getTime()) ? fallbackStart : listingDate,
        end: now,
      };
    } else {
      try {
        const seriesData = await this.getEquitySeries(upper);
        const seriesList = seriesData.data ?? [];
        activeSeries = seriesList.includes("EQ") ? "EQ" : (seriesList[0] ?? "EQ");
      } catch {
        activeSeries = "EQ";
      }
    }

    const dateRanges = getDateRangeChunks(range.start, range.end, 66);
    return Promise.all(
      dateRanges.map(async (dateRange) => {
        const url =
          `/api/NextApi/apiClient/GetQuoteApi?functionName=getHistoricalTradeData` +
          `&symbol=${encodeURIComponent(upper)}` +
          `&series=${encodeURIComponent(activeSeries)}` +
          `&fromDate=${dateRange.start}&toDate=${dateRange.end}`;
        const response = await this.getDataByEndpoint(url);
        return {
          data: Array.isArray(response) ? response : [],
          meta: {
            series: [activeSeries],
            fromDate: dateRange.start,
            toDate: dateRange.end,
            symbols: [upper],
          },
        };
      })
    );
  }

  async getIndexIntradayData(index) {
    const response = await this.getDataByEndpoint(
      `/api/NextApi/apiClient?functionName=getGraphChart` +
        `&type=${encodeURIComponent(index.toUpperCase())}&flag=1D`
    );
    return response?.data || response;
  }

  getIndexOptionChainContractInfo(indexSymbol) {
    return this.getDataByEndpoint(
      `/api/option-chain-contract-info?symbol=${encodeURIComponent(indexSymbol.toUpperCase())}`
    );
  }

  async getIndexOptionChain(indexSymbol, expiry) {
    let resolvedExpiry = expiry;
    if (!resolvedExpiry) {
      const contractInfo = await this.getIndexOptionChainContractInfo(indexSymbol);
      resolvedExpiry = pickNearestExpiry(contractInfo?.expiryDates);
    }
    return this.getDataByEndpoint(
      `/api/option-chain-v3?type=Indices` +
        `&symbol=${encodeURIComponent(indexSymbol.toUpperCase())}` +
        `&expiry=${encodeURIComponent(resolvedExpiry)}`
    );
  }

  getEquityOptionChain(symbol) {
    return this.getDataByEndpoint(
      `/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolDerivativesData` +
        `&symbol=${encodeURIComponent(symbol.toUpperCase())}`
    );
  }
}
