import { Schema } from "effect"

export class NvidiaSmiMissingError extends Schema.TaggedError<NvidiaSmiMissingError, { readonly brand: unique symbol }>()("NvidiaSmiMissingError", {
  message: Schema.String,
}) {}

export class NvidiaSmiFailedError extends Schema.TaggedError<NvidiaSmiFailedError, { readonly brand: unique symbol }>()("NvidiaSmiFailedError", {
  message: Schema.String,
}) {}

export class NvidiaSmiTimeoutError extends Schema.TaggedError<NvidiaSmiTimeoutError, { readonly brand: unique symbol }>()("NvidiaSmiTimeoutError", {
  message: Schema.String,
}) {}

export class GpuUsageParseError extends Schema.TaggedError<GpuUsageParseError, { readonly brand: unique symbol }>()("GpuUsageParseError", {
  message: Schema.String,
}) {}

export type GpuReadError = NvidiaSmiMissingError | NvidiaSmiFailedError | NvidiaSmiTimeoutError | GpuUsageParseError
