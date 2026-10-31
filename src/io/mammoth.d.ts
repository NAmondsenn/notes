declare module 'mammoth/mammoth.browser' {
  interface Result {
    value: string
    messages: unknown[]
  }
  const mammoth: {
    convertToHtml(input: { arrayBuffer: ArrayBuffer }, options?: { styleMap?: string[] }): Promise<Result>
  }
  export default mammoth
}
