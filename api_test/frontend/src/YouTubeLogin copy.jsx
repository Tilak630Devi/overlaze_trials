import { useState } from "react";
import { useGoogleLogin } from "@react-oauth/google";

// Automatically grab the API Key from the .env file
const ENV_API_KEY = 
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_YOUTUBE_API_KEY) || 
  (typeof process !== 'undefined' && process.env && process.env.REACT_APP_YOUTUBE_API_KEY) || 
  "";

// --- HELPER TO STRIP SPECIFIC ATTRIBUTES RECURSIVELY ---
function cleanJsonData(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  
  if (Array.isArray(obj)) {
    return obj.map(cleanJsonData);
  }

  const cleaned = {};
  const blacklistedKeys = ['thumbnails', 'tags', 'regionRestriction', 'topicDetails'];

  for (const key in obj) {
    if (blacklistedKeys.includes(key)) {
      continue; // Skip specified attributes
    }
    cleaned[key] = cleanJsonData(obj[key]);
  }
  return cleaned;
}

export default function YouTubeDashboard() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [apiKey, setApiKey] = useState(ENV_API_KEY);

  // Input states for Options B, C, D
  const [channelUrlsB, setChannelUrlsB] = useState("");
  const [videoUrlsC, setVideoUrlsC] = useState("");
  const [channelUrlsD, setChannelUrlsD] = useState("");

  // UI Component Display States
  const [displayChannels, setDisplayChannels] = useState([]);
  const [displayVideos, setDisplayVideos] = useState([]);
  const [rawJson, setRawJson] = useState(null);

  // --- HELPER: REGEX PARSERS ---
  const extractVideoIds = (text) => {
    const pattern = /(?:v=|\/)([0-9A-Za-z_-]{11})/g;
    const matches = [...text.matchAll(pattern)];
    return [...new Set(matches.map(m => m[1]))].slice(0, 50);
  };

  const extractChannelIds = async (text, key) => {
    const ids = [];
    const ucPattern = /channel\/(UC[0-9A-Za-z_-]{22})/g;
    const ucMatches = [...text.matchAll(ucPattern)];
    ids.push(...ucMatches.map(m => m[1]));

    const handlePattern = /@([A-Za-z0-9_.-]+)/g;
    const handleMatches = [...text.matchAll(handlePattern)];
    const handles = [...new Set(handleMatches.map(m => m[1]))].slice(0, 50);

    for (const handle of handles) {
      try {
        const res = await fetchJSON(`https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=${handle}&key=${key}`);
        if (res.items && res.items.length > 0) ids.push(res.items[0].id);
      } catch (err) {
        console.warn(`Could not resolve handle @${handle}`);
      }
    }
    return [...new Set(ids)].slice(0, 50);
  };

  // Reset display states before changing options
  const resetDisplays = () => {
    setError(null);
    setRawJson(null);
    setDisplayChannels([]);
    setDisplayVideos([]);
  };

  // --- OPTION A: OAUTH LOGIN FLOW ---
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
        
        // Pass data to pretty print states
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

  // --- OPTION B: PUBLIC CHANNEL DATA ---
  const handleFetchPublicChannels = async () => {
    if (!apiKey || !channelUrlsB) return setError("API Key and URLs required.");
    setLoading(true); resetDisplays();

    try {
      const channelIds = await extractChannelIds(channelUrlsB, apiKey);
      if (channelIds.length === 0) throw new Error("No valid channel IDs or handles found.");
      
      const idString = channelIds.join(",");
      const channelData = await fetchJSON(`https://www.googleapis.com/youtube/v3/channels?part=id,snippet,statistics,brandingSettings&id=${idString}&key=${apiKey}`);
      
      if (channelData.items) setDisplayChannels(channelData.items);
      setRawJson(cleanJsonData(channelData));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // --- OPTION C: VIDEO/LIVESTREAM DATA ---
  const handleFetchVideos = async () => {
    if (!apiKey || !videoUrlsC) return setError("API Key and URLs required.");
    setLoading(true); resetDisplays();

    try {
      const videoIds = extractVideoIds(videoUrlsC);
      if (videoIds.length === 0) throw new Error("No valid video IDs found.");

      const idString = videoIds.join(",");
      const videoData = await fetchJSON(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,liveStreamingDetails,contentDetails,status,topicDetails&id=${idString}&key=${apiKey}`);
      
      if (!videoData.items || videoData.items.length === 0) throw new Error("No videos found.");

      const channelIds = [...new Set(videoData.items.map(v => v.snippet.channelId))].join(",");
      const channelData = await fetchJSON(`https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,brandingSettings&id=${channelIds}&key=${apiKey}`);

      if (channelData.items) setDisplayChannels(channelData.items);
      if (videoData.items) setDisplayVideos(videoData.items);

      setRawJson(cleanJsonData({ video_data: videoData, channel_data: channelData }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // --- OPTION D: ANALYTICS / DEEP STATS ---
  const handleFetchAnalytics = async () => {
    if (!apiKey || !channelUrlsD) return setError("API Key and URLs required.");
    setLoading(true); resetDisplays();

    try {
      const channelIds = await extractChannelIds(channelUrlsD, apiKey);
      if (channelIds.length === 0) throw new Error("No valid channel IDs or handles found.");
      
      const idString = channelIds.join(",");
      const analyticsData = await fetchJSON(`https://www.googleapis.com/youtube/v3/channels?part=id,snippet,statistics,topicDetails,contentDetails,status&id=${idString}&key=${apiKey}`);
      
      if (analyticsData.items) setDisplayChannels(analyticsData.items);
      setRawJson(cleanJsonData({ info: "Public analytical endpoints metadata", analyticsData }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ padding: 30, maxWidth: 1000, margin: "0 auto", fontFamily: "sans-serif", backgroundColor: "#1e1e1e", color: "#fff", borderRadius: 12 }}>
      <h1>YouTube Dashboard & Engine</h1>
      <p style={{ color: "#aaa" }}>Batch parse options with deep-attribute cleaning filters automatically run.</p>
      
      {/* <div style={{ marginBottom: 25 }}>
        <label style={{ display: "block", marginBottom: 5, color: "#ccc", fontSize: 14 }}>Active YouTube API Key:</label>
        <input 
          type="text" 
          value={apiKey} 
          onChange={(e) => setApiKey(e.target.value)} 
          placeholder="System pulling key configuration from root .env configuration file"
          style={{ width: "100%", padding: 10, background: "#333", color: "#fff", border: "1px solid #555", borderRadius: 4, boxSizing: "border-box" }}
        />
      </div> */}

      {error && (
        <div style={{ padding: 15, backgroundColor: "#3a0d0d", border: "1px solid red", color: "#ff8888", borderRadius: 8, marginBottom: 20 }}>
          <strong>Error Encountered:</strong> {error}
        </div>
      )}

      {/* Control Tool Sections */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginBottom: 30 }}>
        <section style={sectionStyle}>
          <h3>A) OAuth Application Engine</h3>
          <p style={{ color: "#aaa", fontSize: 13 }}>Token generation validation logic across authenticated YouTube profiles.</p>
          <button onClick={() => login()} disabled={loading} style={btnStyle}>
            {loading ? "Processing..." : "Authorize OAuth Entry"}
          </button>
        </section>

        <section style={sectionStyle}>
          <h3>B) Bulk Channels Parser</h3>
          <textarea 
            placeholder="Paste up to 50 channel URLs/Handles separated by spaces or newlines..."
            value={channelUrlsB} onChange={(e) => setChannelUrlsB(e.target.value)}
            style={textareaStyle} rows={3}
          />
          <button onClick={handleFetchPublicChannels} disabled={loading || !channelUrlsB} style={btnStyle}>Fetch Channels</button>
        </section>

        <section style={sectionStyle}>
          <h3>C) Video & Livestream Monitor</h3>
          <textarea 
            placeholder="Paste up to 50 stream/video links..."
            value={videoUrlsC} onChange={(e) => setVideoUrlsC(e.target.value)}
            style={textareaStyle} rows={3}
          />
          <button onClick={handleFetchVideos} disabled={loading || !videoUrlsC} style={btnStyle}>Process Media Elements</button>
        </section>

        <section style={sectionStyle}>
          <h3>D) Analytical Metrics Core</h3>
          <textarea 
            placeholder="Paste up to 50 channel profiles targeting system profile dimensions..."
            value={channelUrlsD} onChange={(e) => setChannelUrlsD(e.target.value)}
            style={textareaStyle} rows={3}
          />
          <button onClick={handleFetchAnalytics} disabled={loading || !channelUrlsD} style={btnStyle}>Generate Metrics Map</button>
        </section>
      </div>

      {/* --- PRETTY PRINT STRUCTURE VIEW --- */}
      {(displayChannels.length > 0 || displayVideos.length > 0) && (
        <div style={{ marginBottom: 40, border: "1px solid #333", borderRadius: 8, padding: 20, backgroundColor: "#151515" }}>
          <h2 style={{ borderBottom: "2px solid #ff4444", paddingBottom: 8, marginTop: 0, color: "#ff4444" }}>Structured Data Engine Preview</h2>
          
          {/* Active Broadcasts / Videos UI Grid */}
          {displayVideos.length > 0 && (
            <div style={{ marginBottom: 25 }}>
              <h3 style={{ color: "#4faaff" }}>Livestream / Video Artifacts ({displayVideos.length})</h3>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 15 }}>
                {displayVideos.map((video, idx) => {
                  const isLive = video.snippet?.liveBroadcastContent === "live" || video.status?.type === "active";
                  const views = video.liveStreaxgDetails?.concurrentViewers || video.statistics?.viewCount || "N/A";
                  return (
                    <div key={idx} style={{ padding: 15, borderRadius: 6, border: isLive ? "1px solid #4f4" : "1px solid #444", backgroundColor: isLive ? "#091a09" : "#222" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                        <span style={{ fontWeight: "bold", fontSize: 14, color: "#fff", display: "inline-block", maxWidth: "70%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{video.snippet?.title}</span>
                        <span style={{ padding: "3px 8px", borderRadius: 4, fontSize: 11, fontWeight: "bold", background: isLive ? "#00cc00" : "#555", color: "#fff" }}>
                          {isLive ? "🔴 LIVE" : "🎬 VIDEO"}
                        </span>
                      </div>
                      <p style={{ margin: "4px 0", fontSize: 12, color: "#aaa" }}>Channel: {video.snippet?.channelTitle}</p>
                      <p style={{ margin: "4px 0", fontSize: 12, color: "#aaa" }}>{isLive ? "Current Viewers" : "Total Views"}: <strong style={{ color: "#fff" }}>{Number(views).toLocaleString()}</strong></p>
                      <a href={`https://youtube.com/watch?v=${video.id?.videoId || video.id}`} target="_blank" rel="noreferrer" style={{ color: "#4faaff", fontSize: 12, textDecoration: "none", display: "inline-block", marginTop: 6 }}>Open Stream Link →</a>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Channels UI Grid */}
          {displayChannels.length > 0 && (
            <div>
              <h3 style={{ color: "#4faaff" }}>Channel Profiles Loaded ({displayChannels.length})</h3>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 15 }}>
                {displayChannels.map((channel, idx) => (
                  <div key={idx} style={{ padding: 15, borderRadius: 6, border: "1px solid #444", backgroundColor: "#222" }}>
                    <h4 style={{ margin: "0 0 8px 0", color: "#fff" }}>{channel.snippet?.title}</h4>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px 10px", fontSize: 12, color: "#ccc" }}>
                      <div>Subs: <strong style={{ color: "#fff" }}>{Number(channel.statistics?.subscriberCount || 0).toLocaleString()}</strong></div>
                      <div>Videos: <strong style={{ color: "#fff" }}>{Number(channel.statistics?.videoCount || 0).toLocaleString()}</strong></div>
                      <div style={{ gridColumn: "1 / span 2" }}>Total Views: <strong style={{ color: "#fff" }}>{Number(channel.statistics?.viewCount || 0).toLocaleString()}</strong></div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* --- FILTERED RAW JSON OUTPUT --- */}
      {rawJson && (
        <div style={{ marginTop: 30, border: "1px solid #444", borderRadius: 8, backgroundColor: "#0c0c0d", overflow: "hidden" }}>
          <div style={{ backgroundColor: "#1c1c1f", padding: "10px 15px", borderBottom: "1px solid #333", fontWeight: "bold", fontSize: 13, color: "#00ffcc", display: "flex", justifyContent: "space-between" }}>
            <span>Filtered Raw Payload JSON Output</span>
            <span style={{ fontSize: 11, color: "#888" }}>(Thumbnails, Tags, TopicDetails, RegionRestrictions Stripped)</span>
          </div>
          <pre style={{ padding: 15, margin: 0, overflowX: "auto", fontSize: 12, color: "#aaffaa", maxHeight: 500, overflowY: "auto", fontFamily: "monospace" }}>
            {JSON.stringify(rawJson, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

// --- VISUAL DESIGN MODULE CONTROLS ---
const sectionStyle = { border: "1px solid #333", padding: 15, borderRadius: 8, backgroundColor: "#252526", display: "flex", flexDirection: "column", justifyContent: "space-between" };
const textareaStyle = { width: "100%", padding: 8, background: "#1b1b1c", color: "#fff", border: "1px solid #444", borderRadius: 4, marginBottom: 8, resize: "none", boxSizing: "border-box", fontSize: 12 };
const btnStyle = { padding: "8px 16px", cursor: "pointer", fontWeight: "bold", backgroundColor: "#cc181e", color: "#fff", border: "none", borderRadius: 4, transition: "background 0.2s", fontSize: 12, alignSelf: "flex-start" };

// --- SECURE DISPATCH REQUEST INTERCEPTOR ---
async function fetchJSON(url, token = null) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(url, { headers });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || JSON.stringify(data, null, 2));
  return data;
}

// --- OPTION A ENGINE RUNNER ---
async function fetchMyChannelEverything(token) {
  const profile = await fetchJSON("https://www.googleapis.com/oauth2/v3/userinfo", token);
  const channel = await fetchJSON("https://www.googleapis.com/youtube/v3/channels?mine=true&part=id,snippet,statistics,contentDetails,status,topicDetails", token);

  let liveBroadcast = null;
  try {
    const broadcasts = await fetchJSON("https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet,status&broadcastStatus=active", token);
    if (broadcasts.items && broadcasts.items.length > 0) {
      const liveVideo = await fetchJSON(`https://www.googleapis.com/youtube/v3/videos?id=${broadcasts.items[0].id}&part=snippet,liveStreamingDetails,statistics,status`, token);
      if (liveVideo.items && liveVideo.items.length > 0) liveBroadcast = liveVideo.items[0];
    }
  } catch (e) {
    console.warn("Live tracking query halted", e);
  }

  return { source: "OAuth Secure Feed", profile, channel, liveBroadcast };
}