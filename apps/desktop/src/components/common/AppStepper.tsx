import { Check } from "lucide-react";
import {
  Step,
  StepLabel,
  Stepper,
  useTheme,
  type SxProps,
} from "@mui/material";
import { isDefined } from "@maus-inc/utilities";
import { cssTransition, duration } from "../../styles/motion";
import { OVERLAY_RADIUS } from "../../styles/overlay";

export type AppStepperStep = {
  label: string;
  icon: React.ReactNode;
};

export type AppStepperProps = {
  index?: number;
  steps?: AppStepperStep[];
  sx?: SxProps;
  readyIndex?: number;
  onStepClick?: (stepIndex: number) => void;
};

export const AppStepper = ({
  index = 0,
  steps = [],
  sx,
  readyIndex,
  onStepClick,
}: AppStepperProps) => {
  const theme = useTheme();

  const pill = {
    backgroundColor: "primary.main",
    px: 1.5,
    py: 0.5,
  };

  const transition = [
    cssTransition("background-color", duration.base),
    cssTransition("padding", duration.base),
    cssTransition("font-size", duration.base),
    cssTransition("color", duration.base),
    cssTransition("transform", duration.base),
  ].join(", ");

  return (
    <Stepper activeStep={index} orientation="vertical" sx={sx}>
      {steps.map((step, idx) => {
        const completed = idx < index;
        const active = idx === index;
        const clickable =
          onStepClick && (isDefined(readyIndex) ? idx <= readyIndex : true);
        const icon = completed ? (
          <Check size={20} strokeWidth={2} />
        ) : (
          step.icon
        );

        return (
          <Step key={step.label} completed={completed}>
            <StepLabel
              icon={icon}
              sx={{
                borderRadius: OVERLAY_RADIUS.pill,
                display: "flex",
                alignItems: "center",
                opacity: clickable ? 1 : 0.5,
                transition,
                "& .MuiStepLabel-label": {
                  fontSize: 16,
                  transition,
                },
                "& .MuiStepLabel-iconContainer": {
                  mr: 0.5,
                  transition,
                  "& svg": {
                    fontSize: 20,
                    transition,
                  },
                },
                ...(active && {
                  ...pill,
                  "& .MuiStepLabel-label": {
                    fontSize: 18,
                    fontWeight: 600,
                    color: `${theme.vars?.palette?.primary.contrastText} !important`,
                    ml: -1,
                  },
                  "& .MuiStepLabel-iconContainer svg": {
                    fontSize: 22,
                    color: theme.vars?.palette?.primary.contrastText,
                    transform: "scale(1.1)",
                  },
                }),
                ...(clickable && {
                  "&:hover": {
                    transform: "scale(1.05)",
                    cursor: "pointer",
                  },
                }),
              }}
              onClick={clickable ? () => onStepClick(idx) : undefined}
            >
              {step.label}
            </StepLabel>
          </Step>
        );
      })}
    </Stepper>
  );
};
