import { useGoogleLogin } from "@react-oauth/google";

export default function GoogleLoginButton() {
  const login = useGoogleLogin({
    flow: "implicit",

    scope: [
      "openid",
      "email",
      "profile",

      "https://www.googleapis.com/auth/youtube",
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.force-ssl",
    ].join(" "),

    onSuccess: async (tokenResponse) => {
      console.log("Access Token:", tokenResponse.access_token);

      const userInfo = await fetch(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        {
          headers: {
            Authorization: `Bearer ${tokenResponse.access_token}`,
          },
        }
      );

      const user = await userInfo.json();

      console.log("User:", user);

      localStorage.setItem(
        "google_access_token",
        tokenResponse.access_token
      );
    },

    onError: (err) => {
      console.error("Login failed", err);
    },
  });

  return (
    <button
      onClick={() => login()}
      style={{
        padding: "12px 20px",
        borderRadius: "8px",
        border: "none",
        cursor: "pointer",
        fontSize: "16px",
      }}
    >
      Sign in with Google
    </button>
  );
}