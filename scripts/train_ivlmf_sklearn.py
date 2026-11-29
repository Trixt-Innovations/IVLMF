import json
from pathlib import Path
from typing import Any, Dict

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import (
    HistGradientBoostingClassifier,
    HistGradientBoostingRegressor,
    IsolationForest,
)
from sklearn.metrics import (
    average_precision_score,
    classification_report,
    mean_absolute_error,
    r2_score,
    roc_auc_score,
)
from sklearn.model_selection import GroupShuffleSplit

from clean_ivlmf_dataset import clean_dataset


def train_sklearn_from_dataframe(
    df_in: pd.DataFrame,
    artifact_dir: str | Path = "artifacts/sklearn",
) -> Dict[str, Any]:
    df = df_in.copy()
    out_dir = Path(artifact_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    cat_cols = ["orifice_code", "make_norm"]
    for col in cat_cols:
        df[col] = df[col].fillna("UNKNOWN").astype(str).astype("category")

    bench_features = [
        "inlet_size_in",
        "outlet_size_in",
        "area_expansion_ratio",
        "orifice_code",
        "make_norm",
        "set_pressure",
        "pop_1",
        "pop_2",
        "hgt_1",
        "hgt_2",
        "first_pop_drift_pct",
        "abs_first_pop_drift_pct",
        "second_pop_drift_pct",
        "pop_repeatability_pct",
        "blowdown_pct",
        "height_delta_mm",
        "lift_change_pct",
        "out_of_tol_3pct_flag",
        "pop_1_text_fail_flag",
        "pop_2_text_fail_flag",
        "hgt_2_text_fail_flag",
        "visit_number",
        "drift_change_vs_prev_pct",
        "in_service_height_creep_mm",
        "interval_days",
    ]
    model_d_features = bench_features + ["is_failed_visit"]
    numeric_anom_features = [f for f in bench_features if f not in cat_cols]

    # 70 / 15 / 15 valve-grouped split
    gss_1 = GroupShuffleSplit(n_splits=1, test_size=0.30, random_state=42)
    train_idx, temp_idx = next(gss_1.split(df, df["target_condition"], groups=df["valve_id"]))
    train_df = df.iloc[train_idx].copy()
    temp_df = df.iloc[temp_idx].copy()

    gss_2 = GroupShuffleSplit(n_splits=1, test_size=0.50, random_state=42)
    val_rel, test_rel = next(gss_2.split(temp_df, temp_df["target_condition"], groups=temp_df["valve_id"]))
    val_df = temp_df.iloc[val_rel].copy()
    test_df = temp_df.iloc[test_rel].copy()

    # Model B: Condition Classifier
    model_b = HistGradientBoostingClassifier(
        max_iter=200,
        learning_rate=0.05,
        class_weight="balanced",
        categorical_features=cat_cols,
        random_state=42,
    )
    model_b.fit(train_df[bench_features], train_df["target_condition"])

    # Model C: Health Index Regressor
    model_c = HistGradientBoostingRegressor(
        max_iter=200,
        learning_rate=0.05,
        categorical_features=cat_cols,
        random_state=42,
    )
    model_c.fit(train_df[bench_features], train_df["target_health_index"])

    # Model D: Next-Visit Failure Risk Classifier
    train_d = train_df.dropna(subset=["next_visit_failed"]).copy()
    test_d = test_df.dropna(subset=["next_visit_failed"]).copy()
    model_d = HistGradientBoostingClassifier(
        max_iter=150,
        learning_rate=0.03,
        max_depth=4,
        class_weight="balanced",
        categorical_features=cat_cols,
        random_state=42,
    )
    model_d.fit(train_d[model_d_features], train_d["next_visit_failed"].astype(int))

    # Anomaly Detector
    anom_medians = train_df[numeric_anom_features].median()
    anomaly_model = IsolationForest(n_estimators=200, contamination=0.10, random_state=42)
    anomaly_model.fit(train_df[numeric_anom_features].fillna(anom_medians))

    cat_vocab = {col: list(df[col].cat.categories) for col in cat_cols}
    joblib.dump({"model": model_b, "features": bench_features, "categories": cat_vocab}, out_dir / "model_b.joblib")
    joblib.dump({"model": model_c, "features": bench_features, "categories": cat_vocab}, out_dir / "model_c.joblib")
    joblib.dump({"model": model_d, "features": model_d_features, "categories": cat_vocab}, out_dir / "model_d.joblib")
    joblib.dump(
        {"model": anomaly_model, "features": numeric_anom_features, "medians": anom_medians.to_dict()},
        out_dir / "anomaly_if.joblib",
    )

    preds_b = model_b.predict(test_df[bench_features])
    preds_c = model_c.predict(test_df[bench_features])
    probs_d = model_d.predict_proba(test_d[model_d_features])[:, 1]
    y_d = test_d["next_visit_failed"].astype(int)

    metrics = {
        "splits": {
            "train_rows": int(len(train_df)),
            "val_rows": int(len(val_df)),
            "test_rows": int(len(test_df)),
        },
        "model_b_test": classification_report(test_df["target_condition"], preds_b, output_dict=True, zero_division=0),
        "model_c_test": {
            "mae": round(float(mean_absolute_error(test_df["target_health_index"], preds_c)), 4),
            "r2": round(float(r2_score(test_df["target_health_index"], preds_c)), 4),
        },
        "model_d_test": {
            "roc_auc": round(float(roc_auc_score(y_d, probs_d)), 4),
            "pr_auc": round(float(average_precision_score(y_d, probs_d)), 4),
        },
    }
    with open(out_dir / "metrics.json", "w", encoding="utf-8") as fh:
        json.dump(metrics, fh, indent=2)

    return metrics


def train_sklearn_models(
    excel_path: str = "REFINED_IVLMF_DATASET_TRIXT.xlsx",
    artifact_dir: str = "artifacts/sklearn",
) -> Dict[str, Any]:
    df = clean_dataset(excel_path)
    metrics = train_sklearn_from_dataframe(df, artifact_dir=artifact_dir)
    print("Model B Test Macro F1:", round(metrics["model_b_test"]["macro avg"]["f1-score"], 4))
    print("Model C Test MAE / R2:", metrics["model_c_test"])
    print("Model D Test ROC-AUC / PR-AUC:", metrics["model_d_test"])
    return metrics


if __name__ == "__main__":
    train_sklearn_models()