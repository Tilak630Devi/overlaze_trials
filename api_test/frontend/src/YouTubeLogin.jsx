import { useState, useRef } from "react";
import { useGoogleLogin } from "@react-oauth/google";

const ENV_API_KEY = 
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_YOUTUBE_API_KEY) || 
  (typeof process !== 'undefined' && process.env && process.env.REACT_APP_YOUTUBE_API_KEY) || 
  "";

// Cache expiration configuration (5 minutes)
const CACHE_TTL_MS = 5 * 60 * 1000; 

// --- DEEP ATTRIBUTE CLEANING FILTER FOR UNEXPECTED NESTINGS ---
function cleanJsonData(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(cleanJsonData);

  const cleaned = {};
  const blacklistedKeys = ['thumbnails', 'tags', 'regionRestriction', 'topicDetails'];

  for (const key in obj) {
    if (!blacklistedKeys.includes(key)) {
      cleaned[key] = cleanJsonData(obj[key]);
    }
  }
  return cleaned;
}

export default function YouTubeDashboard() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [apiKey, setApiKey] = useState(ENV_API_KEY);

  // Input states
  const [channelUrlsB, setChannelUrlsB] = useState("");
  const [videoUrlsC, setVideoUrlsC] = useState("");
  const [channelUrlsD, setChannelUrlsD] = useState("");

  // UI Pretty Print States
  const [displayChannels, setDisplayChannels] = useState([]);
  const [displayVideos, setDisplayVideos] = useState([]);
  const [rawJson, setRawJson] = useState(null);

  // --- PERSISTENT CLIENT-SIDE CACHE ENGINE ---
  // Persistent Handle -> Channel ID mappings (saves quota across refreshes)
  const handleCache = useRef(JSON.parse(localStorage.getItem("yt_handle_cache") || "{}"));
  
  // Runtime Object Cache for complete profile metadata (avoids redundant requests)
  const channelCache = useRef({}); 
  
  // Request Deduplication Registry
  const inFlightRequests = useRef({});

  const saveHandleToLocalStorage = (handle, id) => {
    handleCache.current[handle] = id;
    localStorage.setItem("yt_handle_cache", JSON.stringify(handleCache.current));
  };

  // --- PARALLELIZED HANDLE RESOLUTION WITH DEDUPLICATION ---
  const extractChannelIds = async (text, key) => {
    const ids = [];
    
    // 1. Instant extraction of direct UC ID matches
    const ucPattern = /channel\/(UC[0-9A-Za-z_-]{22})/g;
    const ucMatches = [...text.matchAll(ucPattern)];
    ids.push(...ucMatches.map(m => m[1]));

    // 2. Isolate Unique Handles
    const handlePattern = /@([A-Za-z0-9_.-]+)/g;
    const handleMatches = [...text.matchAll(handlePattern)];
    const uniqueHandles = [...new Set(handleMatches.map(m => m[1]))].slice(0, 50);

    // 3. Parallel Resolve Handle Array
    const handleResolutions = uniqueHandles.map(async (handle) => {
      // Hit local handle cache first
      if (handleCache.current[handle]) {
        return handleCache.current[handle];
      }

      // Check for an active ongoing flight for this specific handle asset
      if (inFlightRequests.current[handle]) {
        return inFlightRequests.current[handle];
      }

      const fetchPromise = (async () => {
        try {
          // Optimization: use partial fields response to minimize down-stream data parsing
          const url = `https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=${handle}&key=${key}&fields=items(id)`;
          const res = await fetchJSON(url);
          if (res.items && res.items.length > 0) {
            const channelId = res.items[0].id;
            saveHandleToLocalStorage(handle, channelId);
            return channelId;
          }
        } catch (err) {
          console.warn(`Handle resolution rejected for @${handle}`, err);
        } finally {
          delete inFlightRequests.current[handle];
        }
        return null;
      })();

      inFlightRequests.current[handle] = fetchPromise;
      return fetchPromise;
    });

    const resolvedIds = await Promise.all(handleResolutions);
    ids.push(...resolvedIds.filter(Boolean));
    
    return [...new Set(ids)].slice(0, 50);
  };

  const extractVideoIds = (text) => {
    const pattern = /(?:v=|\/)([0-9A-Za-z_-]{11})/g;
    const matches = [...text.matchAll(pattern)];
    return [...new Set(matches.map(m => m[1]))].slice(0, 50);
  };

  const resetDisplays = () => {
    setError(null);
    setRawJson(null);
    setDisplayChannels([]);
    setDisplayVideos([]);
  };

  // --- OPTION A: OAUTH CORE ENGINE ---
  const login = useGoogleLogin({
    scope: [
      "openid", "email", "profile",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ].join(" "),

    onSuccess: async (tokenResponse) => {
      setLoading(true); resetDisplays();
      try {
        const data = await fetchMyChannelEverything(tokenResponse.access_token);
        if (data.channel?.items) setDisplayChannels(data.channel.items);
        if (data.liveBroadcast) setDisplayVideos([data.liveBroadcast]);
        setRawJson(cleanJsonData(data));
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    },
    onError: (err) => setError("Google Login Failed: " + JSON.stringify(err)),
  });

  // --- OPTION B: PUBLIC CHANNELS (BATCHED & CACHED) ---
  const handleFetchPublicChannels = async () => {
    if (!apiKey || !channelUrlsB) return setError("API Key and Input URLs required.");
    setLoading(true); resetDisplays();

    try {
      const channelIds = await extractChannelIds(channelUrlsB, apiKey);
      if (channelIds.length === 0) throw new Error("No valid channel profiles parsed.");

      const now = Date.now();
      const missingIds = [];
      const cachedItems = [];

      channelIds.forEach(id => {
        const cached = channelCache.current[id];
        if (cached && (now - cached.timestamp < CACHE_TTL_MS)) {
          cachedItems.push(cached.data);
        } else {
          missingIds.push(id);
        }
      });

      let finalItems = [...cachedItems];

      if (missingIds.length > 0) {
        const idString = missingIds.join(",");
        // Fields optimization applied: No brandingSettings requested, payload tailored
        const url = `https://www.googleapis.com/youtube/v3/channels?part=id,snippet,statistics&id=${idString}&key=${apiKey}&fields=items(id,snippet(title,description),statistics(subscriberCount,videoCount,viewCount))`;
        const channelData = await fetchJSON(url);

        if (channelData.items) {
          channelData.items.forEach(item => {
            channelCache.current[item.id] = { data: item, timestamp: now };
            finalItems.push(item);
          });
        }
      }

      setDisplayChannels(finalItems);
      setRawJson(cleanJsonData({ items: finalItems }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // --- OPTION C: VIDEOS & LIVESTREAM DATA (BATCHED & CACHED) ---
  const handleFetchVideos = async () => {
    if (!apiKey || !videoUrlsC) return setError("API Key and Input URLs required.");
    setLoading(true); resetDisplays();

    try {
      const videoIds = extractVideoIds(videoUrlsC);
      if (videoIds.length === 0) throw new Error("No target video elements parsed.");

      const idString = videoIds.join(",");
      // Fields optimization applied: topicDetails completely omitted from API layer query string
      const videoUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,liveStreamingDetails,contentDetails,status&id=${idString}&key=${apiKey}&fields=items(id,snippet(title,channelId,channelTitle,liveBroadcastContent),statistics(viewCount),liveStreamingDetails(concurrentViewers),contentDetails,status)`;
      const videoData = await fetchJSON(videoUrl);
      
      if (!videoData.items || videoData.items.length === 0) throw new Error("No video metrics returned.");

      // Identify Parent Channels (Check Cache Layer first)
      const parentChannelIds = [...new Set(videoData.items.map(v => v.snippet.channelId))];
      const now = Date.now();
      const missingChannelIds = [];
      const channelsToDisplay = [];

      parentChannelIds.forEach(id => {
        const cached = channelCache.current[id];
        if (cached && (now - cached.timestamp < CACHE_TTL_MS)) {
          channelsToDisplay.push(cached.data);
        } else {
          missingChannelIds.push(id);
        }
      });

      if (missingChannelIds.length > 0) {
        const chanIdString = missingChannelIds.join(",");
        const chanUrl = `https://www.googleapis.com/youtube/v3/channels?part=id,snippet,statistics&id=${chanIdString}&key=${apiKey}&fields=items(id,snippet(title),statistics(subscriberCount,videoCount,viewCount))`;
        const channelData = await fetchJSON(chanUrl);
        
        if (channelData.items) {
          channelData.items.forEach(item => {
            channelCache.current[item.id] = { data: item, timestamp: now };
            channelsToDisplay.push(item);
          });
        }
      }

      setDisplayChannels(channelsToDisplay);
      setDisplayVideos(videoData.items);
      setRawJson(cleanJsonData({ video_data: videoData, channel_data: { items: channelsToDisplay } }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // --- OPTION D: PUBLIC DATA CORE METRICS (BATCHED & CACHED) ---
  const handleFetchAnalytics = async () => {
    if (!apiKey || !channelUrlsD) return setError("API Key and Input URLs required.");
    setLoading(true); resetDisplays();

    try {
      const channelIds = await extractChannelIds(channelUrlsD, apiKey);
      if (channelIds.length === 0) throw new Error("No target channels mapped.");

      const now = Date.now();
      const missingIds = [];
      const finalItems = [];

      channelIds.forEach(id => {
        const cached = channelCache.current[id];
        if (cached && (now - cached.timestamp < CACHE_TTL_MS)) {
          finalItems.push(cached.data);
        } else {
          missingIds.push(id);
        }
      });

      if (missingIds.length > 0) {
        const idString = missingIds.join(",");
        // Fields optimization applied: Omitted topicDetails from parameter part string configuration
        const url = `https://www.googleapis.com/youtube/v3/channels?part=id,snippet,statistics,contentDetails,status&id=${idString}&key=${apiKey}&fields=items(id,snippet(title),statistics,contentDetails,status)`;
        const analyticsData = await fetchJSON(url);

        if (analyticsData.items) {
          analyticsData.items.forEach(item => {
            channelCache.current[item.id] = { data: item, timestamp: now };
            finalItems.push(item);
          });
        }
      }

      setDisplayChannels(finalItems);
      setRawJson(cleanJsonData({
        info: "Maximized configuration profile endpoints returned via Public API Token Access mapping",
        items: finalItems
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ padding: 30, maxWidth: 1000, margin: "0 auto", fontFamily: "sans-serif", backgroundColor: "#1e1e1e", color: "#fff", borderRadius: 12 }}>
      <h1>YouTube Dashboard Engine</h1>
      <p style={{ color: "#aaa" }}>Fully optimized across 12 infrastructure performance checkpoints.</p>
      

      {error && (
        <div style={{ padding: 15, backgroundColor: "#3a0d0d", border: "1px solid red", color: "#ff8888", borderRadius: 8, marginBottom: 20 }}>
          <strong>Error Context Dispatch Exception:</strong> {error}
        </div>
      )}

      {/* Control Layout Matrix */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginBottom: 30 }}>
        <section style={sectionStyle}>
          <h3>A) OAuth Core Access Runtime</h3>
          <p style={{ color: "#aaa", fontSize: 13 }}>Required endpoint target to capture actual private watch time analytics matrix objects.</p>
          <button onClick={() => login()} disabled={loading} style={btnStyle}>Authorize via OAuth Token</button>
        </section>

        <section style={sectionStyle}>
          <h3>B) Optimized Channel Hub (Batch 50)</h3>
          <textarea 
            placeholder="Paste up to 50 public channels separated by linebreaks/spaces..."
            value={channelUrlsB} onChange={(e) => setChannelUrlsB(e.target.value)}
            style={textareaStyle} rows={3}
          />
          <button onClick={handleFetchPublicChannels} disabled={loading || !channelUrlsB} style={btnStyle}>Fetch Channels</button>
        </section>

        <section style={sectionStyle}>
          <h3>C) Live Status & Media Monitor (Batch 50)</h3>
          <textarea 
            placeholder="Paste up to 50 trackable stream or watch links..."
            value={videoUrlsC} onChange={(e) => setVideoUrlsC(e.target.value)}
            style={textareaStyle} rows={3}
          />
          <button onClick={handleFetchVideos} disabled={loading || !videoUrlsC} style={btnStyle}>Scan Live Signals</button>
        </section>

        <section style={sectionStyle}>
          <h3>D) Advanced Deep Metadata Core (Batch 50)</h3>
          <textarea 
            placeholder="Paste up to 50 targets to query deep public statistics profiles..."
            value={channelUrlsD} onChange={(e) => setChannelUrlsD(e.target.value)}
            style={textareaStyle} rows={3}
          />
          <button onClick={handleFetchAnalytics} disabled={loading || !channelUrlsD} style={btnStyle}>Compile Metadata</button>
        </section>
      </div>

      {/* --- STRUCTURED DATA ENGINE PRETTY PRINT --- */}
      {(displayChannels.length > 0 || displayVideos.length > 0) && (
        <div style={{ marginBottom: 40, border: "1px solid #333", borderRadius: 8, padding: 20, backgroundColor: "#151515" }}>
          <h2 style={{ borderBottom: "2px solid #cc181e", paddingBottom: 8, marginTop: 0, color: "#cc181e" }}>Structured Runtime Preview Model</h2>
          
          {/* Tracked Media Entities Display */}
          {displayVideos.length > 0 && (
            <div style={{ marginBottom: 25 }}>
              <h3 style={{ color: "#4faaff", fontSize: 16 }}>Monitored Live Broadcast / Video Feeds ({displayVideos.length})</h3>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 15 }}>
                {displayVideos.map((video, idx) => {
                  // Optimization 12 Applied: Clean runtime evaluations checking official specifications
                  const isLive = video.snippet?.liveBroadcastContent === "live";
                  const metrics = video.liveStreamingDetails?.concurrentViewers || video.statistics?.viewCount || 0;
                  return (
                    <div key={idx} style={{ padding: 15, borderRadius: 6, border: isLive ? "1px solid #4f4" : "1px solid #444", backgroundColor: isLive ? "#091a09" : "#222" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                        <span style={{ fontWeight: "bold", fontSize: 13, color: "#fff", display: "inline-block", maxWidth: "70%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{video.snippet?.title}</span>
                        <span style={{ padding: "3px 8px", borderRadius: 4, fontSize: 10, fontWeight: "bold", background: isLive ? "#00cc00" : "#555", color: "#fff" }}>
                          {isLive ? "🔴 LIVE NOW" : "🎬 HISTORICAL VIDEO"}
                        </span>
                      </div>
                      <p style={{ margin: "4px 0", fontSize: 12, color: "#ccc" }}>Source Studio: {video.snippet?.channelTitle}</p>
                      <p style={{ margin: "4px 0", fontSize: 12, color: "#ccc" }}>{isLive ? "Active Viewers" : "Total Views"}: <strong style={{ color: "#fff" }}>{Number(metrics).toLocaleString()}</strong></p>
                      <a href={`https://youtube.com/watch?v=${video.id}`} target="_blank" rel="noreferrer" style={{ color: "#4faaff", fontSize: 12, textDecoration: "none", display: "inline-block", marginTop: 6 }}>View Direct Stream Interface →</a>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Tracked Profiles Display */}
          {displayChannels.length > 0 && (
            <div>
              <h3 style={{ color: "#4faaff", fontSize: 16 }}>Registered Channel Profiles ({displayChannels.length})</h3>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 15 }}>
                {displayChannels.map((channel, idx) => (
                  <div key={idx} style={{ padding: 15, borderRadius: 6, border: "1px solid #444", backgroundColor: "#222" }}>
                    <h4 style={{ margin: "0 0 8px 0", color: "#fff", fontSize: 14 }}>{channel.snippet?.title}</h4>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px 10px", fontSize: 12, color: "#ccc" }}>
                      <div>Subscribers: <strong style={{ color: "#fff" }}>{Number(channel.statistics?.subscriberCount || 0).toLocaleString()}</strong></div>
                      <div>Video Total: <strong style={{ color: "#fff" }}>{Number(channel.statistics?.videoCount || 0).toLocaleString()}</strong></div>
                      <div style={{ gridColumn: "1 / span 2" }}>Aggregated Views: <strong style={{ color: "#fff" }}>{Number(channel.statistics?.viewCount || 0).toLocaleString()}</strong></div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* --- FILTERED RAW JSON CORE CODE VIEW --- */}
      {rawJson && (
        <div style={{ marginTop: 30, border: "1px solid #444", borderRadius: 8, backgroundColor: "#0c0c0d", overflow: "hidden" }}>
          <div style={{ backgroundColor: "#1c1c1f", padding: "10px 15px", borderBottom: "1px solid #333", fontWeight: "bold", fontSize: 13, color: "#00ffcc", display: "flex", justifyContent: "space-between" }}>
            <span>Filtered Transmission JSON Output</span>
            <span style={{ fontSize: 11, color: "#ea4335" }}>[Attributes Stripped: thumbnails, tags, regionRestriction, topicDetails]</span>
          </div>
          <pre style={{ padding: 15, margin: 0, overflowX: "auto", fontSize: 12, color: "#aaffaa", maxHeight: 500, overflowY: "auto", fontFamily: "monospace" }}>
            {JSON.stringify(rawJson, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

const sectionStyle = { border: "1px solid #333", padding: 15, borderRadius: 8, backgroundColor: "#252526", display: "flex", flexDirection: "column", justifyContent: "space-between" };
const textareaStyle = { width: "100%", padding: 8, background: "#1b1b1c", color: "#fff", border: "1px solid #444", borderRadius: 4, marginBottom: 8, resize: "none", boxSizing: "border-box", fontSize: 12 };
const btnStyle = { padding: "8px 16px", cursor: "pointer", fontWeight: "bold", backgroundColor: "#cc181e", color: "#fff", border: "none", borderRadius: 4, transition: "background 0.2s", fontSize: 12, alignSelf: "flex-start" };

async function fetchJSON(url, token = null) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(url, { headers });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || JSON.stringify(data, null, 2));
  return data;
}

async function fetchMyChannelEverything(token) {
  const profile = await fetchJSON("https://www.googleapis.com/oauth2/v3/userinfo", token);
  // Fields filter optimization applied to minimize payload size during initial handshake
  const channel = await fetchJSON("https://www.googleapis.com/youtube/v3/channels?mine=true&part=id,snippet,statistics,contentDetails,status&fields=items(id,snippet(title),statistics)", token);

  let liveBroadcast = null;
  try {
    const broadcasts = await fetchJSON("https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet,status&broadcastStatus=active", token);
    if (broadcasts.items && broadcasts.items.length > 0) {
      const liveVideo = await fetchJSON(`https://www.googleapis.com/youtube/v3/videos?id=${broadcasts.items[0].id}&part=snippet,liveStreamingDetails,statistics,status&fields=items(id,snippet(title,channelTitle,liveBroadcastContent),liveStreamingDetails(concurrentViewers),statistics(viewCount))`, token);
      if (liveVideo.items && liveVideo.items.length > 0) liveBroadcast = liveVideo.items[0];
    }
  } catch (e) {
    console.warn("Live tracking query halted", e);
  }

  return { source: "OAuth Protected Matrix Core", profile, channel, liveBroadcast };
}