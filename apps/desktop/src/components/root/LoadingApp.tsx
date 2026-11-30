import { Box } from "@mui/material";
import { useIntl } from "react-intl";
import { DotMatrixLoader } from "../common/DotMatrixLoader";

export const LoadingApp = () => {
  const intl = useIntl();
  return (
    <Box
      sx={{
        width: "100%",
        height: "100%",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <DotMatrixLoader
        size={32}
        dotSize={4}
        aria-label={intl.formatMessage({ defaultMessage: "Loading mausVoice" })}
      />
    </Box>
  );
};
