export interface AIProvider {
    generate(prompt: string): Promise<unknown>;
}
