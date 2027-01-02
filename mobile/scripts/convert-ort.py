#!/usr/bin/env python3
"""Convert a Kale ONNX model to ONNX Runtime's ORT format.

Usage: convert-ort.py <src.onnx> <dst.ort>

The ORT format is tied to the ONNX Runtime version, so the converter must use
the same onnxruntime version as the onnxruntime-web pin in mobile/package.json.
"""
import sys

EXPECTED_VERSION = "1.31.1"


def main():
    if len(sys.argv) != 3:
        sys.exit("usage: convert-ort.py <src.onnx> <dst.ort>")
    try:
        import onnxruntime as ort
    except ImportError as error:
        sys.exit(
            f"convert-ort: onnxruntime {EXPECTED_VERSION} is not available ({error}). "
            "Set up the converter with: python3 -m venv mobile/.kale-assets/ort-venv && "
            "mobile/.kale-assets/ort-venv/bin/pip install onnxruntime==1.31.1"
        )
    if ort.__version__ != EXPECTED_VERSION:
        sys.exit(
            f"convert-ort: found onnxruntime {ort.__version__}, need {EXPECTED_VERSION} "
            "to match the onnxruntime-web pin in mobile/package.json"
        )

    src, dst = sys.argv[1], sys.argv[2]
    options = ort.SessionOptions()
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.optimized_model_filepath = dst
    options.add_session_config_entry("session.save_model_format", "ORT")
    options.log_severity_level = 3
    session = ort.InferenceSession(src, options, providers=["CPUExecutionProvider"])

    # The ORT flatbuffer serializer's table order is not byte-stable (it follows
    # process address layout), so verify the written model loads and keeps the
    # same input/output signature instead of comparing bytes to a pinned hash.
    check_options = ort.SessionOptions()
    check_options.add_session_config_entry("session.load_model_format", "ORT")
    check_options.log_severity_level = 3
    check = ort.InferenceSession(dst, check_options, providers=["CPUExecutionProvider"])
    signature = lambda model: (
        [(item.name, item.shape, item.type) for item in model.get_inputs()],
        [(item.name, item.shape, item.type) for item in model.get_outputs()],
    )
    if signature(check) != signature(session):
        sys.exit(f"convert-ort: {dst} does not match the source model signature")

    print(
        f"convert-ort: onnxruntime {ort.__version__} converted {src} -> {dst} "
        f"({len(session.get_inputs())} inputs)"
    )


if __name__ == "__main__":
    main()
