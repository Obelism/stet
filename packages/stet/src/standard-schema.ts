// The part of https://standardschema.dev that is used, copied as the spec allows

export type StandardSchemaV1<Input = unknown, Output = Input> = {
	readonly '~standard': {
		readonly version: 1
		readonly vendor: string
		readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>
		readonly types?: { readonly input: Input; readonly output: Output } | undefined
	}
}

type Result<Output> =
	| { readonly value: Output; readonly issues?: undefined }
	| { readonly issues: ReadonlyArray<Issue> }

export type Issue = {
	readonly message: string
	readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
}
