import torch
import numpy as np
from aiohttp import web
from server import PromptServer
import base64
from io import BytesIO
from PIL import Image
from collections import OrderedDict

DEBUG_MODE = False
PREVIEW_RESOLUTION = 512

def debug_print(*args, **kwargs):
    if DEBUG_MODE:
        print(*args, **kwargs)

DEFAULT_LGG = {
    "lift": {"hue": 0.0, "sat": 0.0, "strength": 1.0, "luma": 0.0},
    "gamma": {"hue": 0.0, "sat": 0.0, "strength": 1.0, "luma": 0.0},
    "gain": {"hue": 0.0, "sat": 0.0, "strength": 1.0, "luma": 0.0},
}

preview_cache = OrderedDict()
MAX_CACHE_ITEMS = 10


def prune_node_cache(workflow_id, node_id):
    debug_print("[OlmLGG] Pruning cache for workflow:", workflow_id, ", node id:", node_id)
    prefix = f"lgg_{workflow_id}_{node_id}"
    for key in list(preview_cache.keys()):
        if key.startswith(prefix):
            del preview_cache[key]


def hsl_to_lift_rgb(hue, sat, strength):
    angle = hue * 2 * np.pi
    r = np.cos(angle) * sat
    g = np.cos(angle - (2 * np.pi / 3)) * sat
    b = np.cos(angle + (2 * np.pi / 3)) * sat
    return [
        r * strength * 0.5,
        g * strength * 0.5,
        b * strength * 0.5
    ]

def hsl_to_gamma_rgb(hue, sat, strength):
    angle = hue * 2 * np.pi
    r = np.cos(angle) * sat
    g = np.cos(angle - (2 * np.pi / 3)) * sat
    b = np.cos(angle + (2 * np.pi / 3)) * sat
    return [
        max(0.1, 1.0 + r * (strength - 1.0) * 2),
        max(0.1, 1.0 + g * (strength - 1.0) * 2),
        max(0.1, 1.0 + b * (strength - 1.0) * 2)
    ]

def hsl_to_gain_rgb(hue, sat, strength):
    angle = hue * 2 * np.pi
    r = np.cos(angle) * sat
    g = np.cos(angle - (2 * np.pi / 3)) * sat
    b = np.cos(angle + (2 * np.pi / 3)) * sat
    return [
        1.0 + r * strength,
        1.0 + g * strength,
        1.0 + b * strength
    ]

def apply_lift_gamma_gain(image_tensor, lift_params, gamma_params, gain_params):
    device = image_tensor.device
    result = image_tensor.clone()

    lift_rgb = hsl_to_lift_rgb(lift_params['hue'], lift_params['sat'], lift_params['strength'])
    gamma_rgb = hsl_to_gamma_rgb(gamma_params['hue'], gamma_params['sat'], gamma_params['strength'])
    gain_rgb = hsl_to_gain_rgb(gain_params['hue'], gain_params['sat'], gain_params['strength'])

    lift_tensor = torch.tensor(lift_rgb, device=device, dtype=image_tensor.dtype).view(1, 1, 1, 3)
    gamma_tensor = torch.tensor(gamma_rgb, device=device, dtype=image_tensor.dtype).view(1, 1, 1, 3)
    gain_tensor = torch.tensor(gain_rgb, device=device, dtype=image_tensor.dtype).view(1, 1, 1, 3)

    lift_luma_tensor = torch.tensor(lift_params.get("luma", 0.0), device=device).view(1, 1, 1, 1)
    gamma_luma_tensor = torch.tensor(gamma_params.get("luma", 0.0), device=device).view(1, 1, 1, 1)
    gain_luma_tensor = torch.tensor(gain_params.get("luma", 0.0), device=device).view(1, 1, 1, 1)

    result = result + lift_tensor + lift_luma_tensor

    result = torch.pow(torch.clamp(result, min=0.001), 1.0 / torch.clamp(gamma_tensor, min=0.001))
    result = result + gamma_luma_tensor

    result = result * gain_tensor
    result = result + gain_luma_tensor

    result = torch.clamp(result, 0.0, 1.0)
    return result



def downscale_image(tensor, size=(PREVIEW_RESOLUTION, PREVIEW_RESOLUTION)):
    if tensor.dim() == 3:
        tensor = tensor.unsqueeze(0)
    B, H, W, C = tensor.shape
    max_w, max_h = size
    aspect = W / H

    if W / max_w > H / max_h:
        target_w = max_w
        target_h = round(max_w / aspect)
    else:
        target_h = max_h
        target_w = round(max_h * aspect)

    resized = torch.nn.functional.interpolate(
        tensor.permute(0, 3, 1, 2),
        size=(target_h, target_w),
        mode='bilinear',
        align_corners=False
    ).permute(0, 2, 3, 1)

    return resized.squeeze(0)


def tensor_to_pil(tensor):
    tensor = tensor.clamp(0, 1).cpu().numpy()
    return Image.fromarray((tensor * 255).astype("uint8"))


def encode_to_base64(img: Image.Image) -> str:
    buffered = BytesIO()
    img.save(buffered, format="PNG")
    return base64.b64encode(buffered.getvalue()).decode("utf-8")


def load_thumbnail_image(cache_key):
    if cache_key not in preview_cache:
        raise ValueError("[OlmLGG] No cached image available. Please run the node first.")
    return downscale_image(preview_cache[cache_key], size=(PREVIEW_RESOLUTION, PREVIEW_RESOLUTION))



@PromptServer.instance.routes.post("/olm/api/lgg/update")
async def handle_lgg_preview(request):
    debug_print("[OlmLGG] /olm/api/lgg/update")
    try:
        data = await request.json()
        debug_print("[OlmLGG] data:", data)

        key = request.query.get("key")
        if not key:
            return web.json_response({"status": "error", "message": "Missing cache key"}, status=400)

        lift_params = data.get("lift", DEFAULT_LGG["lift"])
        gamma_params = data.get("gamma", DEFAULT_LGG["gamma"])
        gain_params = data.get("gain", DEFAULT_LGG["gain"])

        image = load_thumbnail_image(key)
        adjusted = apply_lift_gamma_gain(image.unsqueeze(0), lift_params, gamma_params, gain_params)
        img = tensor_to_pil(adjusted.squeeze(0))
        img_str = encode_to_base64(img)

        return web.json_response({"status": "success", "updatedimage": f"data:image/png;base64,{img_str}"})

    except Exception as e:
        debug_print("[OlmLGG] Error during preview:", str(e))
        return web.json_response({"status": "error", "message": str(e)}, status=400)


class OlmLGG:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "version": ("STRING", {"default": "init"}),
                "image": ("IMAGE",),
                "lift_hue": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.001}),
                "lift_sat": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.001}),
                "lift_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 2.0, "step": 0.01}),
                "lift_luma": ("FLOAT", {"default": 0.0, "min": -1.0, "max": 1.0, "step": 0.01}),
                "gamma_hue": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.001}),
                "gamma_sat": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.001}),
                "gamma_strength": ("FLOAT", {"default": 1.0, "min": 0.1, "max": 2.0, "step": 0.01}),
                "gamma_luma": ("FLOAT", {"default": 0.0, "min": -1.0, "max": 1.0, "step": 0.01}),
                "gain_hue": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.001}),
                "gain_sat": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.001}),
                "gain_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 2.0, "step": 0.01}),
                "gain_luma": ("FLOAT", {"default": 0.0, "min": -1.0, "max": 1.0, "step": 0.01}),
            },
            "hidden": {
                "extra_pnginfo": "EXTRA_PNGINFO",
                "node_id": "UNIQUE_ID",
            }
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    FUNCTION = "apply_color_adjustments"
    CATEGORY = "image/color"

    def apply_color_adjustments(
        self,
        version,
        image: torch.Tensor,
        lift_hue: float, lift_sat: float, lift_strength: float, lift_luma: float,
        gamma_hue: float, gamma_sat: float, gamma_strength: float, gamma_luma: float,
        gain_hue: float, gain_sat: float, gain_strength: float, gain_luma: float,
        extra_pnginfo=None, node_id=None,
    ):
        debug_print("=" * 60)
        debug_print(f"[OlmLGG] Node {node_id} executed (Backend)")

        debug_print("\n[OlmLGG] [Input Parameters]")
        debug_print(f"[Lift] H={lift_hue:.3f}, S={lift_sat:.3f}, Str={lift_strength:.3f}, Luma={lift_luma:.3f}")
        debug_print(f"[Gamma] H={gamma_hue:.3f}, S={gamma_sat:.3f}, Str={gamma_strength:.3f}, Luma={gamma_luma:.3f}")
        debug_print(f"[Gain] H={gain_hue:.3f}, S={gain_sat:.3f}, Str={gain_strength:.3f}, Luma={gain_luma:.3f}")
        debug_print(f"[OlmLGG] Image shape: {image.shape}, dtype: {image.dtype}, device: {image.device}")

        lift_params = {"hue": lift_hue, "sat": lift_sat, "strength": lift_strength, "luma": lift_luma}
        gamma_params = {"hue": gamma_hue, "sat": gamma_sat, "strength": gamma_strength, "luma": gamma_luma}
        gain_params = {"hue": gain_hue, "sat": gain_sat, "strength": gain_strength, "luma": gain_luma}

        debug_print(f"\n[OlmLGG] [RGB Conversions]")
        debug_print(f"[Lift RGB]: {hsl_to_lift_rgb(hue=lift_hue, sat=lift_sat, strength=lift_strength)}")
        debug_print(f"[Gamma RGB]: {hsl_to_gamma_rgb(hue=gamma_hue, sat=gamma_sat, strength=gamma_strength)}")
        debug_print(f"[Gain RGB]: {hsl_to_gain_rgb(hue=gain_hue, sat=gain_sat, strength=gain_strength)}")

        workflow_id = None
        if extra_pnginfo and "workflow" in extra_pnginfo:
            workflow_id = extra_pnginfo["workflow"].get("id", "unknown")
        if node_id is None:
            node_id = "x"
        cache_key = f"lgg_{workflow_id}_{node_id}"
        debug_print("[OlmLGG] cache key:", cache_key)

        prune_node_cache(workflow_id, node_id)
        preview_cache[cache_key] = image.clone().detach()
        preview_cache.move_to_end(cache_key)

        if len(preview_cache) > MAX_CACHE_ITEMS:
            oldest_key, _ = preview_cache.popitem(last=False)
            debug_print(f"[OlmLGG] Pruned oldest cache entry: {oldest_key}")

        try:
            adjusted_image = apply_lift_gamma_gain(image, lift_params, gamma_params, gain_params)
            debug_print(f"[OlmLGG] [Success] Color adjustment applied successfully")
        except Exception as e:
            debug_print(f"[OlmLGG] [Error] Failed to apply color adjustment: {e}")
            adjusted_image = image

        current_lgg_values = {
            "lift": lift_params,
            "gamma": gamma_params,
            "gain": gain_params,
        }

        debug_print("=" * 60)

        return {
            "ui": {
                "lgg_values": [current_lgg_values],
                "cache_key": cache_key,
            },
            "result": (adjusted_image,),
        }


NODE_CLASS_MAPPINGS = {
    "OlmLGG": OlmLGG,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "OlmLGG": "Olm Lift Gamma Gain (LGG)",
}


WEB_DIRECTORY = "./web"
