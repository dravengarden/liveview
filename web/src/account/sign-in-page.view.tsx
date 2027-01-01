import KeyIcon from "@mui/icons-material/KeyOutlined";
import { Box, Button, CircularProgress, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { BrandMark } from "@/ui/BrandMark.view.tsx";

export interface SignInPageViewProps {
  readonly title: string;
  readonly hint: string;
  /** Why the last attempt, or the session itself, is over. */
  readonly problem: string | undefined;
  readonly action: string;
  readonly busy: boolean;
  readonly onSignIn: () => void;
}

/** The whole screen of a library that nothing is known about before a sign-in. On a
 *  phone the action is in reach of the thumb; on a larger screen all of it is one group. */
export function SignInPageView(
  { title, hint, problem, action, busy, onSignIn }: SignInPageViewProps,
): ReactNode {
  return (
    <Stack
      component="main"
      sx={{
        flex: "1 1 auto",
        height: "100dvh",
        minHeight: 0,
        overflowY: "auto",
        alignItems: "center",
        justifyContent: { sm: "center" },
        gap: { sm: 5 },
        px: 3,
        pt: "calc(env(safe-area-inset-top, 0px) + 24px)",
        pb: "calc(env(safe-area-inset-bottom, 0px) + 24px)",
      }}
    >
      <Stack
        sx={{
          flex: { xs: "1 0 auto", sm: "none" },
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          maxWidth: 360,
          py: 3,
        }}
      >
        <Box
          component={BrandMark}
          sx={{ width: 96, height: 96, display: "block", mb: 3 }}
        />
        <Typography
          component="h1"
          sx={{ fontSize: "2rem", lineHeight: 1.2, fontWeight: 700, letterSpacing: "-0.02em" }}
        >
          LiveView
        </Typography>
        <Typography color="text.secondary" sx={{ mt: 1, fontSize: "1.0625rem", lineHeight: 1.5 }}>
          {title}
        </Typography>
      </Stack>
      <Stack sx={{ flex: "none", width: "100%", maxWidth: 360, gap: 1.5 }}>
        {problem !== undefined && (
          <Typography
            role="alert"
            sx={{
              px: 2,
              py: 1.25,
              borderRadius: "14px",
              border: 1,
              borderColor: "divider",
              bgcolor: "action.hover",
              fontSize: "0.9375rem",
              textAlign: "center",
            }}
          >
            {problem}
          </Typography>
        )}
        <Button
          fullWidth
          variant="contained"
          disableElevation
          disabled={busy}
          onClick={onSignIn}
          startIcon={busy
            ? <CircularProgress size={18} color="inherit" thickness={5} />
            : <KeyIcon />}
          sx={{
            minHeight: 52,
            borderRadius: "14px",
            textTransform: "none",
            fontSize: "1.0625rem",
            fontWeight: 600,
          }}
        >
          {action}
        </Button>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ textAlign: "center", fontSize: "0.8125rem", lineHeight: 1.5, textWrap: "balance" }}
        >
          {hint}
        </Typography>
      </Stack>
    </Stack>
  );
}
