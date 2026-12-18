export interface AIProvider {
    generate(prompt: string, responseFormat?: Record<string, unknown>): Promise<unknown>;
}
