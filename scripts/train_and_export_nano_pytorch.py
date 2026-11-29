import json
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import torch
import torch.nn as nn
from sklearn.model_selection import GroupShuffleSplit
from sklearn.preprocessing import StandardScaler
from torch.utils.data import DataLoader, TensorDataset

from clean_ivlmf_dataset import clean_dataset


class ValveHealthMLP(nn.Module):
    def __init__(self, input_dim: int) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(input_dim, 64),
            nn.SiLU(),
            nn.Dropout(0.10),
            nn.Linear(64, 32),
            nn.SiLU(),
            nn.Linear(32, 1),
            nn.Sigmoid(),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # Scale sigmoid output into [0.02, 0.99] to match bounded health index range
        return 0.02 + 0.97 * self.net(x)


def prepare_tensors(
    df: pd.DataFrame,
    numeric_cols: List[str],
    cat_cols: List[str],
    cat_vocab: Optional[Dict[str, List[str]]] = None,
) -> Tuple[np.ndarray, Dict[str, List[str]]]:
    num_part = df[numeric_cols].astype(np.float32).reset_index(drop=True)
    if cat_vocab is None:
        cat_vocab = {}
    encoded_frames: List[pd.DataFrame] = [num_part]

    for col in cat_cols:
        values = df[col].fillna("UNKNOWN").astype(str)
        if col not in cat_vocab:
            cat_vocab[col] = sorted(values.unique().tolist())
        cats = cat_vocab[col]
        cat_series = pd.Categorical(values, categories=cats)
        dummies = pd.get_dummies(cat_series, prefix=col, dtype=np.float32)
        encoded_frames.append(dummies)

    combined = pd.concat(encoded_frames, axis=1)
    return combined.to_numpy(dtype=np.float32), cat_vocab


def train_and_export_nano_from_dataframe(
    df_in: pd.DataFrame,
    out_dir: str | Path = "artifacts/jetson_pytorch",
    epochs: int = 80,
    batch_size: int = 32,
) -> Dict[str, float]:
    df = df_in.copy()
    target_dir = Path(out_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    numeric_cols = [
        "inlet_size_in",
        "outlet_size_in",
        "area_expansion_ratio",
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
    cat_cols = ["orifice_code", "make_norm"]

    gss = GroupShuffleSplit(n_splits=1, test_size=0.20, random_state=42)
    train_idx, test_idx = next(gss.split(df, df["target_health_index"], groups=df["valve_id"]))
    train_df = df.iloc[train_idx].copy()
    test_df = df.iloc[test_idx].copy()

    # Fit imputers and scalers strictly on training rows to prevent leakage
    medians = train_df[numeric_cols].median()
    train_df[numeric_cols] = train_df[numeric_cols].fillna(medians)
    test_df[numeric_cols] = test_df[numeric_cols].fillna(medians)

    X_train_raw, cat_vocab = prepare_tensors(train_df, numeric_cols, cat_cols)
    X_test_raw, _ = prepare_tensors(test_df, numeric_cols, cat_cols, cat_vocab)

    # Standardize only the leading numeric block; keep one-hot columns unscaled
    n_num = len(numeric_cols)
    scaler = StandardScaler()
    X_train_raw[:, :n_num] = scaler.fit_transform(X_train_raw[:, :n_num])
    X_test_raw[:, :n_num] = scaler.transform(X_test_raw[:, :n_num])
    scaler_mean = scaler.mean_
    scaler_scale = scaler.scale_
    if scaler_mean is None or scaler_scale is None:
        raise RuntimeError("StandardScaler did not compute its mean and scale.")

    y_train = train_df["target_health_index"].to_numpy(dtype=np.float32).reshape(-1, 1)
    y_test = test_df["target_health_index"].to_numpy(dtype=np.float32).reshape(-1, 1)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    train_loader = DataLoader(
        TensorDataset(torch.from_numpy(X_train_raw), torch.from_numpy(y_train)),
        batch_size=batch_size,
        shuffle=True,
    )

    model = ValveHealthMLP(input_dim=X_train_raw.shape[1]).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    criterion = nn.SmoothL1Loss(beta=0.02)

    model.train()
    for _ in range(epochs):
        for bx, by in train_loader:
            bx, by = bx.to(device), by.to(device)
            optimizer.zero_grad()
            preds = model(bx)
            loss = criterion(preds, by)
            loss.backward()
            optimizer.step()

    model.eval()
    with torch.no_grad():
        test_preds = model(torch.from_numpy(X_test_raw).to(device)).cpu().numpy()
        mae = float(np.mean(np.abs(test_preds - y_test)))

    preprocess_meta = {
        "input_dim": int(X_train_raw.shape[1]),
        "n_num": n_num,
        "numeric_cols": numeric_cols,
        "cat_cols": cat_cols,
        "cat_vocab": cat_vocab,
        "medians": {k: float(v) for k, v in medians.to_dict().items()},
        "scaler_mean": [float(v) for v in scaler_mean.tolist()],
        "scaler_scale": [float(v) for v in scaler_scale.tolist()],
    }

    torch.save(
        {
            "state_dict": model.state_dict(),
            **preprocess_meta,
        },
        target_dir / "health_index_nano.pt",
    )

    (target_dir / "preprocess.json").write_text(
        json.dumps(preprocess_meta, indent=2) + "\n",
        encoding="utf-8",
    )

    # Export ONNX model on CPU for Jetson Orin Nano ONNX Runtime / trtexec conversion
    cpu_model = ValveHealthMLP(input_dim=X_train_raw.shape[1]).cpu()
    cpu_model.load_state_dict({k: v.cpu() for k, v in model.state_dict().items()})
    cpu_model.eval()
    dummy_input = torch.randn(1, X_train_raw.shape[1], dtype=torch.float32)
    torch.onnx.export(
        cpu_model,
        (dummy_input,),
        str(target_dir / "health_index_nano.onnx"),
        input_names=["features"],
        output_names=["health_index"],
        dynamic_axes={"features": {0: "batch"}, "health_index": {0: "batch"}},
        opset_version=17,
    )

    return {"mae": round(mae, 4), "train_rows": int(len(train_df)), "test_rows": int(len(test_df))}


def train_and_export_nano(
    excel_path: str = "REFINED_IVLMF_DATASET_TRIXT.xlsx",
    out_dir: str = "artifacts/jetson_pytorch",
    epochs: int = 80,
    batch_size: int = 32,
) -> None:
    df = clean_dataset(excel_path)
    target_dir = Path(out_dir)
    metrics = train_and_export_nano_from_dataframe(
        df, out_dir=target_dir, epochs=epochs, batch_size=batch_size
    )
    print(
        f"PyTorch Test MAE: {metrics['mae']:.4f} | Saved .pt, .onnx, and preprocess.json to {target_dir.resolve()}"
    )


if __name__ == "__main__":
    train_and_export_nano()