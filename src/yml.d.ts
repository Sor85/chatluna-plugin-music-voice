// The host's @chatluna/ui-client/client entry imports locales/*.yml; both the server and client builds compile it.
declare module '*.yml' {
  const messages: Record<string, string>
  export default messages
}
