import re
from pathlib import Path
from typing import Tuple

import numpy as np
import pandas as pd


def canonicalize_valve_id(row: pd.Series) -> str:
    rv = row["Relief Valve No."]
    if pd.notna(rv):
        token = str(rv).strip().upper()
        if token and token not in {"NAN", "NONE", "N/A", "NIL", "[ILLEGIBLE]"}:
            if re.match(r"^\d+\.0$", token):
                token = token[:-2]
            return f"RV-{token}"

    sn = row["Serial Number"]
    if pd.notna(sn):
        token = str(sn).strip().upper()
        if token and token not in {"NAN", "NONE", "N/A", "NIL", "[ILLEGIBLE]"}:
            return f"SN-{token}"

    return f"ROW-{row.name}"


def normalize_make(raw_make: object) -> str:
    s = re.sub(r"\s+", " ", str(raw_make).strip().upper())
    if s in {"AND. G.", "ANDERSON G.", "ANDERSON GREENWOOD"}:
        return "ANDERSON GREENWOOD"
    if s == "BROADY HULL-UK":
        return "BROADY"
    return s


def parse_valve_size(raw_size: object) -> Tuple[float, float, str]:
    s = str(raw_size).strip().upper().replace('"', "").replace(" ", "")
    api_match = re.match(r"^(\d+(?:\.\d+)?)([D-T])(\d+(?:\.\d+)?)$", s)
    if api_match:
        return float(api_match.group(1)), float(api_match.group(3)), api_match.group(2)

    dn_match = re.match(r"^DN(\d+)$", s)
    if dn_match:
        inches = round(float(dn_match.group(1)) / 25.4, 2)
        return inches, inches, "NONE"

    if "X" in s:
        left, right = s.split("X", 1)
        try:
            inlet = float(left.split("/")[0]) / float(left.split("/")[1]) if "/" in left else float(left)
            outlet = float(right.split("/")[0]) / float(right.split("/")[1]) if "/" in right else float(right)
            return inlet, outlet, "NONE"
        except ValueError:
            return np.nan, np.nan, "NONE"

    if s == "11/2":
        return 1.5, 1.5, "NONE"

    if "/" in s:
        try:
            num, den = s.split("/", 1)
            val = float(num) / float(den)
            return val, val, "NONE"
        except ValueError:
            return np.nan, np.nan, "NONE"

    try:
        val = float(s)
        return val, val, "NONE"
    except ValueError:
        return np.nan, np.nan, "NONE"


def clean_numeric_column(series: pd.Series) -> pd.Series:
    cleaned = series.astype(str).str.replace("mm", "", case=False).str.strip()
    return pd.to_numeric(cleaned, errors="coerce")


def clean_dataset(excel_path: str, output_csv: str = "data/cleaned_ivlmf_v2.csv") -> pd.DataFrame:
    df = pd.read_excel(excel_path, sheet_name="ivlmf-datasetv2")

    if "Unnamed: 15" in df.columns:
        shifted_mask = df["Unnamed: 15"].notna() & df["Type/style"].isna()
        df.loc[shifted_mask, "Type/style"] = df.loc[shifted_mask, "Unnamed: 15"]
        df = df.drop(columns=["Unnamed: 15"])

    df = df.drop(columns=[c for c in ("Temperature",) if c in df.columns])
    df["orig_row_idx"] = np.arange(len(df))
    df["valve_id"] = df.apply(canonicalize_valve_id, axis=1)

    df["test_date"] = pd.to_datetime(df["Date"], dayfirst=True, errors="coerce")
    missing_dates = df["test_date"].isna()
    if missing_dates.any():
        df.loc[missing_dates, "test_date"] = pd.to_datetime(
            df.loc[missing_dates, "Date"], errors="coerce"
        )

    df["sort_date"] = df["test_date"].fillna(pd.Timestamp("2014-01-01"))
    df = df.sort_values(["valve_id", "sort_date", "orig_row_idx"]).reset_index(drop=True)

    df["make_norm"] = df["Make"].apply(normalize_make)
    parsed_sizes = df["Size"].apply(parse_valve_size)
    df["inlet_size_in"] = [item[0] for item in parsed_sizes]
    df["outlet_size_in"] = [item[1] for item in parsed_sizes]
    df["orifice_code"] = [item[2] for item in parsed_sizes]
    df["area_expansion_ratio"] = np.where(
        df["inlet_size_in"] > 0, (df["outlet_size_in"] / df["inlet_size_in"]) ** 2, np.nan
    )

    df["set_pressure"] = clean_numeric_column(df["Set Pressure (bar)"])
    df["pop_1"] = clean_numeric_column(df["1st Pop (bar)"])
    df["pop_2"] = clean_numeric_column(df["2nd Pop (bar)"])
    df["reseat_pressure"] = clean_numeric_column(df["Reseat Pressure"])
    df["hgt_1"] = clean_numeric_column(df["1st Height (mm)"])
    df["hgt_2"] = clean_numeric_column(df["2nd Height (mm)"])

    # Capture text failure states before numeric coercion turns them into NaN
    df["pop_1_text_fail_flag"] = (df["1st Pop (bar)"].notna() & df["pop_1"].isna()).astype(int)
    df["pop_2_text_fail_flag"] = (df["2nd Pop (bar)"].notna() & df["pop_2"].isna()).astype(int)
    df["hgt_2_text_fail_flag"] = (df["2nd Height (mm)"].notna() & df["hgt_2"].isna()).astype(int)

    df["first_pop_drift_pct"] = ((df["pop_1"] - df["set_pressure"]) / df["set_pressure"]) * 100.0
    df["abs_first_pop_drift_pct"] = df["first_pop_drift_pct"].abs()
    df["second_pop_drift_pct"] = ((df["pop_2"] - df["set_pressure"]) / df["set_pressure"]) * 100.0
    df["pop_repeatability_pct"] = ((df["pop_2"] - df["pop_1"]).abs() / df["set_pressure"]) * 100.0
    df["blowdown_pct"] = ((df["set_pressure"] - df["reseat_pressure"]) / df["set_pressure"]) * 100.0
    df["height_delta_mm"] = df["hgt_2"] - df["hgt_1"]
    df["lift_change_pct"] = np.where(
        df["hgt_1"] > 0, ((df["hgt_2"] - df["hgt_1"]) / df["hgt_1"]) * 100.0, np.nan
    )
    df["out_of_tol_3pct_flag"] = (df["abs_first_pop_drift_pct"] > 3.0).astype(int)

    # Partition lag and sequence calculations strictly by canonical valve_id
    df["visit_number"] = df.groupby("valve_id").cumcount() + 1
    df["prev_abs_drift_pct"] = df.groupby("valve_id")["abs_first_pop_drift_pct"].shift(1)
    df["drift_change_vs_prev_pct"] = df["abs_first_pop_drift_pct"] - df["prev_abs_drift_pct"]
    df["prev_hgt_2"] = df.groupby("valve_id")["hgt_2"].shift(1)
    df["in_service_height_creep_mm"] = df["hgt_1"] - df["prev_hgt_2"]
    df["prev_date"] = df.groupby("valve_id")["test_date"].shift(1)
    df["interval_days"] = (df["test_date"] - df["prev_date"]).dt.days.where(lambda s: s > 0, np.nan)

    def derive_condition(row: pd.Series) -> str:
        remark = str(row["status/remark"]).strip().upper()
        if (
            any(k in remark for k in ("FAILED", "BAD"))
            or row["pop_1_text_fail_flag"] == 1
            or row["hgt_2_text_fail_flag"] == 1
        ):
            return "FAILED"
        if any(k in remark for k in ("RECONDITION", "SERVICED", "REPAIRED")) or row["pop_2_text_fail_flag"] == 1:
            return "SERVICE_OR_DRIFT"
        if pd.notna(row["abs_first_pop_drift_pct"]) and row["abs_first_pop_drift_pct"] > 3.0:
            return "SERVICE_OR_DRIFT"
        return "OK"

    df["target_condition"] = df.apply(derive_condition, axis=1)
    df["is_failed_visit"] = (df["target_condition"] == "FAILED").astype(int)
    df["next_visit_failed"] = df.groupby("valve_id")["is_failed_visit"].shift(-1)

    drift_pen = (df["abs_first_pop_drift_pct"].fillna(20.0) / 15.0).clip(0.0, 1.0)
    rep_pen = (df["pop_repeatability_pct"].fillna(5.0) / 10.0).clip(0.0, 1.0)
    blowdown = df["blowdown_pct"]
    blowdown_dev = np.where(blowdown.isna(), 0.0, np.maximum(0.0, np.maximum(blowdown - 12.0, 4.0 - blowdown)))
    blowdown_pen = np.clip(blowdown_dev / 10.0, 0.0, 1.0)
    remark_pen = df["target_condition"].map({"OK": 0.02, "SERVICE_OR_DRIFT": 0.30, "FAILED": 0.90})

    df["target_health_index"] = (
        1.0 - (0.40 * drift_pen + 0.15 * rep_pen + 0.10 * blowdown_pen + 0.35 * remark_pen)
    ).clip(0.02, 0.99).round(4)

    cleaned_df = df.dropna(subset=["set_pressure"]).reset_index(drop=True)
    out_file = Path(output_csv)
    out_file.parent.mkdir(parents=True, exist_ok=True)
    cleaned_df.to_csv(out_file, index=False)
    return cleaned_df


if __name__ == "__main__":
    result = clean_dataset("REFINED_IVLMF_DATASET_TRIXT.xlsx")
    print(f"Cleaned rows: {len(result)}, unique valves: {result['valve_id'].nunique()}")