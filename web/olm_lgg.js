// @ts-ignore
import { app } from "../../scripts/app.js";
import { ColorWheelWidget } from "./color_wheel_widget.js";
import { SliderWidget } from "./strength_slider_widget.js";


export const SLIDER_WIDTH = 120;
export const WHEEL_DIAMETER = 120;

const PREVIEW_PADDING = 10;
const WIDGETS_AREA_HEIGHT = 200;
const CONTROLS_AREA_HEIGHT = 320;
const PREVIEW_MIN_HEIGHT = 80;


const DEFAULT_LGG = {
  lift: { hue: 0.0, sat: 0.0, strength: 1.0, luma: 0.0 },
  gamma: { hue: 0.0, sat: 0.0, strength: 1.0, luma: 0.0 },
  gain: { hue: 0.0, sat: 0.0, strength: 1.0, luma: 0.0 },
};


function removeInputs(node, filter) {
    if (!node ||
        node.type !== "OlmLGG" ||
        node.id === -1 ||
        !Array.isArray(node.inputs)) {
        return;
    }
    console.log(`[OlmLGG] Node ${node.id}: removeInputs`);
    for (let i = node.inputs.length - 1; i >= 0; i--) {
        if (filter(node.inputs[i])) {
            try {
                console.log(`[OlmLGG] Node ${node.id}: removed input:`, node.inputs[i].name);
                node.removeInput(i);
            } catch (error) {
                console.warn(`[OlmLGG] Node ${node.id}: skipping input removal (graph not ready):`, node.inputs[i].name);
            }
        }
    }
}


function createPreviewUpdateFunction(node) {
    let debounceTimer = null;
    return () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {

            if (!node.previewCacheKey) {
                console.warn("[OlmLGG] No cached image available. Please run the node first.");
                return;
            }

            fetch(`/olm/api/lgg/update?key=${encodeURIComponent(node.previewCacheKey)}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...node.properties.lgg_values }),
            })
                .then(res => res.json())
                .then(data => {
                    if (data.status === "success" && data.updatedimage) {
                        const img = new Image();
                        img.onload = () => {
                            node._previewImage = img;
                            node.setDirtyCanvas(true, true);
                        };
                        img.src = data.updatedimage;
                    }
                })
                .catch(err => console.warn("[OlmLGG] Preview update failed:", err));
        }, 100);
    };
}


app.registerExtension({
  name: "olm.color.lgg",
  async beforeRegisterNodeDef(nodeType, nodeData, app) {

    if (nodeData.name === "OlmLGG") {
      const originalOnNodeCreated = nodeType.prototype.onNodeCreated;
      const originalOnDrawForeground = nodeType.prototype.onDrawForeground;
      const originalOnConfigure = nodeType.prototype.onConfigure;
      const onExecutedOriginal = nodeType.prototype.onExecuted;

      nodeType.prototype.onNodeCreated = function () {
        originalOnNodeCreated?.call(this);

        this.resizable = true;
        this.properties = this.properties || {};
        if (!this.properties.lgg_values) {
          this.properties.lgg_values = JSON.parse(JSON.stringify(DEFAULT_LGG));
        }

        this.widgets.forEach((w) => {
          if (w.name === "version" || w.name.endsWith("_hue") || w.name.endsWith("_sat")) {
            console.log(`[OlmLGG] Node ${this.id}: Hiding widget`, w.name);
            w.hidden = true;
            w.computeSize = function () {
              return [0, -4];
            };
          }
        });

        this.updateLGGValue = (type, values) => {
          if (!this.properties.lgg_values[type]) return;

          const prev = { ...this.properties.lgg_values[type] };
          Object.assign(this.properties.lgg_values[type], values);

          for (const key in values) {
            const widgetName = `${type}_${key}`;
            const widget = this.widgets.find((w) => w.name === widgetName);
            if (widget && widget.value !== values[key]) {
              widget.value = values[key];
            }
          }

          console.log(`[OlmLGG] Node ${this.id}: updateLGGValue(${type})`, {
            previous: prev,
            updated: this.properties.lgg_values[type],
          });

          this.setDirtyCanvas(true, true);
          this.requestPreviewUpdate();
        };

        this.requestPreviewUpdate = createPreviewUpdateFunction(this);

        this.custom_widgets = [];

        const createWheel = (name) => {
          return new ColorWheelWidget(
            this,
            `${name}_ColorWheel`,
            this.properties.lgg_values[name],
            (v) => this.updateLGGValue(name, { hue: v.hue, sat: v.sat })
          );
        };

        this.liftWheel = createWheel("lift");
        this.gammaWheel = createWheel("gamma");
        this.gainWheel = createWheel("gain");

        this.custom_widgets.push(
          this.liftWheel,
          this.gammaWheel,
          this.gainWheel
        );

        const createSlider = (name) => {
          console.log("[OlmLGG] createSlider, name:", name);
          return new SliderWidget(
            this,
            `${name}_StrengthSlider`,
            this.properties.lgg_values[name].strength,
            (val) => this.updateLGGValue(name, { strength: val }),
            name.toLowerCase().includes("gamma") ? 0.1 : 0,
            2.0,
            SLIDER_WIDTH,
          );
        };

        this.liftSlider = createSlider("lift");
        this.gammaSlider = createSlider("gamma");
        this.gainSlider = createSlider("gain");

        this.custom_widgets.push(
          this.liftSlider,
          this.gammaSlider,
          this.gainSlider
        );

        const createLumaSlider = (wheelName) => {
          return new SliderWidget(
            this,
            `${wheelName}_LumaSlider`,
            this.properties.lgg_values[wheelName].luma,
            (val) => this.updateLGGValue(wheelName, { luma: val }),
            -1.0, 1.0,
            SLIDER_WIDTH,
            "Luminosity"
          );
        };

        this.liftLumaSlider = createLumaSlider("lift");
        this.gammaLumaSlider = createLumaSlider("gamma");
        this.gainLumaSlider = createLumaSlider("gain");

        this.custom_widgets.push(
          this.liftLumaSlider,
          this.gammaLumaSlider,
          this.gainLumaSlider
        );

        this.onWidgetChanged = (name, value, prev_value) => {
          if (!name || name === undefined) return;

          console.log("[OlmLGG] onWidgetChanged, name:", name, ", value:", value, ", prev_value:", prev_value);

          if (name.endsWith("_strength")) {
            console.log("[OlmLGG] Strength value adjusted.");
            const type = name.split("_")[0];
            if (this[`${type}Slider`] && typeof this[`${type}Slider`].setValue === 'function') {
              console.log(`[OlmLGG] Node ${this.id}: Widget ${name} changed externally to ${value}`);
              this[`${type}Slider`].setValue(value, true);
              this.properties.lgg_values[type].strength = value;
              this.setDirtyCanvas(true, true);
            }
          }

          if (name.endsWith("_luma")) {
            const type = name.split("_")[0];
            const slider = this[`${type}LumaSlider`];
            if (slider && typeof slider.setValue === 'function') {
              console.log(`[OlmLGG] luma widget changed externally → ${type}: ${value}`);
              slider.setValue(value, true);
              if (this.properties.lgg_values?.[type]) {
                this.properties.lgg_values[type].luma = value;
              }
              this.setDirtyCanvas(true, true);
            }
          }

          return value;
        };

        this.addWidget("button", "Reset Adjustments", "reset", () => {
          const confirmed = window.confirm(
            "Are you sure you want to reset the color adjustments?"
          );
          if (confirmed) {
            const debugReset = {};

            for (const key of ["lift", "gamma", "gain"]) {
              const defaults = DEFAULT_LGG[key];

              this.updateLGGValue(key, {
                hue: defaults.hue,
                sat: defaults.sat,
                strength: defaults.strength,
                luma: defaults.luma,
              });

              const strengthWidget = this.widgets.find(
                (w) => w.name === `${key}_strength`
              );
              if (strengthWidget) {
                strengthWidget.value = defaults.strength;
              }

              const wheel = this[`${key}Wheel`];
              if (wheel) {
                wheel.value.hue = defaults.hue;
                wheel.value.sat = defaults.sat;
              }

              const slider = this[`${key}Slider`];
              if (slider && typeof slider.setValue === 'function') {
                slider.setValue(defaults.strength, true);
              }

              const lumaSlider = this[`${key}LumaSlider`];
              if (lumaSlider && typeof lumaSlider.setValue === 'function') {
                lumaSlider.setValue(defaults.luma, true);
              }

              debugReset[key] = { ...defaults };
            }

            console.log(
              `[OlmLGG] Node ${this.id}: Reset adjustments`,
              debugReset
            );
            this.requestPreviewUpdate();
            this.setDirtyCanvas(true, true);
          }
        });

        this.setDirtyCanvas(true, true);
      };


      nodeType.prototype.computeSize = function (out) {
        let size = LiteGraph.LGraphNode.prototype.computeSize.call(this, out);
        const minWidth = WHEEL_DIAMETER * 3 + 80;
        const minHeight = WIDGETS_AREA_HEIGHT + PREVIEW_MIN_HEIGHT + CONTROLS_AREA_HEIGHT;
        size[0] = Math.max(minWidth, size[0]);
        size[1] = Math.max(minHeight, size[1]);
        return size;
      };


      nodeType.prototype.onDrawForeground = function (ctx) {
        originalOnDrawForeground?.call(this, ctx);
        if (this.flags.collapsed) return;

        ctx.save();
        ctx.font = "14px Arial";
        ctx.fillStyle = "#ccc";
        ctx.textAlign = "center";

        const padding = 20;
        const sectionWidth = WHEEL_DIAMETER + padding;
        const startX = (this.size[0] - (sectionWidth * 3 - padding)) / 2;

        const previewY = WIDGETS_AREA_HEIGHT;
        const previewAvailableWidth = this.size[0] - PREVIEW_PADDING * 2;
        const previewX = PREVIEW_PADDING;

        const previewAvailableHeight = Math.max(
          PREVIEW_MIN_HEIGHT,
          this.size[1] - WIDGETS_AREA_HEIGHT - CONTROLS_AREA_HEIGHT
        );

        const wheelY = this.size[1] - CONTROLS_AREA_HEIGHT + 30;

        if (this._previewImage && this._previewImage.complete) {
          const img = this._previewImage;
          const aspect = img.width / img.height;

          let drawWidth, drawHeight;
          if (aspect >= 1) {
            drawWidth = previewAvailableWidth;
            drawHeight = previewAvailableWidth / aspect;
            if (drawHeight > previewAvailableHeight) {
              drawHeight = previewAvailableHeight;
              drawWidth = previewAvailableHeight * aspect;
            }
          } else {
            drawHeight = previewAvailableHeight;
            drawWidth = previewAvailableHeight * aspect;
            if (drawWidth > previewAvailableWidth) {
              drawWidth = previewAvailableWidth;
              drawHeight = previewAvailableWidth / aspect;
            }
          }

          const drawX = previewX + (previewAvailableWidth - drawWidth) / 2;
          const drawY = previewY + (previewAvailableHeight - drawHeight) / 2;

          ctx.save();
          ctx.globalAlpha = 0.95;
          ctx.drawImage(img, drawX, drawY, drawWidth, drawHeight);
          ctx.strokeStyle = "#888";
          ctx.lineWidth = 1;
          ctx.strokeRect(drawX, drawY, drawWidth, drawHeight);
          ctx.restore();
        } else {
          ctx.save();
          ctx.fillStyle = "#1a1a1a";
          ctx.strokeStyle = "#444";
          ctx.lineWidth = 1;
          ctx.fillRect(previewX, previewY, previewAvailableWidth, previewAvailableHeight);
          ctx.strokeRect(previewX, previewY, previewAvailableWidth, previewAvailableHeight);
          ctx.fillStyle = "#666";
          ctx.font = "12px Arial";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(
            "Run the graph once to generate preview.",
            this.size[0] / 2,
            previewY + previewAvailableHeight / 2
          );
          ctx.restore();
        }

        const wheels = [this.liftWheel, this.gammaWheel, this.gainWheel];
        const labels = ["Lift", "Gamma", "Gain"];

        for (let i = 0; i < wheels.length; i++) {
          const wheel = wheels[i];
          if (!wheel) continue;

          const label = labels[i];
          const sectionX = startX + i * sectionWidth;
          const centerX = sectionX + WHEEL_DIAMETER / 2;

          ctx.fillText(label, centerX, wheelY - 10);
          wheel.x = sectionX;
          wheel.y = wheelY;

          ctx.save();
          ctx.translate(wheel.x, wheel.y);
          wheel.draw(ctx);
          ctx.restore();
        }

        const sliders = [this.liftSlider, this.gammaSlider, this.gainSlider];
        for (let i = 0; i < sliders.length; i++) {
          const slider = sliders[i];
          if (!slider) continue;

          const sectionX = startX + i * sectionWidth;
          const sliderY = wheelY + WHEEL_DIAMETER + 10;

          slider.x = sectionX;
          slider.y = sliderY;

          ctx.save();
          ctx.translate(slider.x, slider.y);
          slider.draw(ctx);
          ctx.restore();
        }

        const lumaSliders = [
          this.liftLumaSlider,
          this.gammaLumaSlider,
          this.gainLumaSlider
        ];

        for (let i = 0; i < lumaSliders.length; i++) {
          const slider = lumaSliders[i];
          if (!slider) continue;

          const sectionX = startX + i * sectionWidth;
          const sliderY = wheelY + WHEEL_DIAMETER + 60;

          slider.x = sectionX;
          slider.y = sliderY;

          ctx.save();
          ctx.translate(slider.x, slider.y);
          slider.draw(ctx);
          ctx.restore();
        }

        ctx.restore();
      };


      nodeType.prototype.onExecuted = function (message) {
        console.log(`[OlmLGG] Node ${this.id}: onExecuted`);
        onExecutedOriginal?.apply(this, arguments);

        let key = message?.cache_key;

        if (Array.isArray(key)) {
          key = key.join("");
        }

        if (typeof key === "string") {
          this.previewCacheKey = key;
          this.requestPreviewUpdate();
        } else {
          console.warn("[OlmLGG] Missing or invalid cache key:", key);
        }
      };


      nodeType.prototype.forceUpdate = function () {
        console.log(`[OlmLGG] Node ${this.id}: forceUpdate`);
        const versionWidget = this.widgets.find(w => w.name === "version");
        if (versionWidget) {
          versionWidget.value = Date.now().toString();
        }
      };


      nodeType.prototype.onConfigure = function (info) {
        originalOnConfigure?.call(this, info);

        if (this.properties.lgg_values) {
          for (const type in this.properties.lgg_values) {
            const values = this.properties.lgg_values[type];

            const wheel = this[`${type}Wheel`];
            if (wheel) {
              Object.assign(wheel.value, values);
            }

            const slider = this[`${type}Slider`];
            if (slider && typeof slider.setValue === 'function') {
              slider.setValue(values.strength ?? 0.0, true);
            }

            const lumaSlider = this[`${type}LumaSlider`];
            if (lumaSlider && typeof lumaSlider.setValue === 'function') {
              lumaSlider.setValue(values.luma ?? 0.0, true);
            }
          }

          console.log(
            `[OlmLGG] Node ${this.id}: Configured from saved state:`,
            this.properties.lgg_values
          );
        }

        removeInputs(this, input => input.type === "FLOAT");

        this.forceUpdate();

        this.setDirtyCanvas(true, true);
      };


      nodeType.prototype.onAdded = function () {
        console.log("[OlmLGG] onAdded");

        const node = this;

        const originalOnMouseDown = node.onMouseDown;
        const originalOnMouseMove = node.onMouseMove;
        const originalOnMouseUp = node.onMouseUp;
        const originalOnMouseLeave = node.onMouseLeave;

        node.onMouseDown = function (event, localPos, graphCanvas) {
          if (originalOnMouseDown?.call(this, event, localPos, graphCanvas)) return true;
          if (this.custom_widgets) {
            for (const w of this.custom_widgets) {
              if (w.onMouseDown?.(event, localPos)) return true;
            }
          }
          return false;
        };

        node.onMouseMove = function (event, localPos, graphCanvas) {
          if (originalOnMouseMove?.call(this, event, localPos, graphCanvas)) return true;
          if (this.custom_widgets) {
            for (const w of this.custom_widgets) {
              if (w.onMouseMove?.(event, localPos)) return true;
            }
          }
          return false;
        };

        node.onMouseUp = function (event, localPos, graphCanvas) {
          if (originalOnMouseUp?.call(this, event, localPos, graphCanvas)) return true;
          console.log(`[OlmLGG] Node ${this.id}: onMouseUp`);
          if (this.custom_widgets) {
            for (const w of this.custom_widgets) {
              if (w.onMouseUp?.(event, localPos)) return true;
            }
          }
          return false;
        };

        node.onMouseLeave = function (event, localPos, graphCanvas) {
          if (originalOnMouseLeave?.call(this, event, localPos, graphCanvas)) return true;
          console.log(`[OlmLGG] Node ${this.id}: onMouseLeave`);
          if (this.custom_widgets) {
            for (const w of this.custom_widgets) {
              if (w.onMouseUp?.(event, localPos)) {
                console.log(`[OlmLGG] Widget ${w.name}: onMouseLeave triggered onMouseUp fallback`);
                return true;
              }
            }
          }
          return false;
        };

        removeInputs(this, input => input.type === "FLOAT");
        this.setDirtyCanvas(true, true);
      }

    }
  },
});
